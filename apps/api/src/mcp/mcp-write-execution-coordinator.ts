import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { MCP_WRITE_CAPABILITIES, mcpWriteOperationIdentity, parseMcpWriteInput, type McpWriteActor, type McpWriteCapability } from "./mcp-write-capabilities.js";
import type { McpScope } from "./mcp-scopes.js";
import type { McpIntegrationContext } from "./mcp-analytics-tools.js";
import { McpPersistenceService, type McpActionRow, type McpExecutionTokenBinding } from "./mcp-persistence.service.js";
import { McpWriteAdapters, projectMcpWriteResult } from "./mcp-write-adapters.js";

const ACTION_LIFETIME_MS = 15 * 60 * 1000;
const UNFINISHED_CAPABILITIES = new Set<McpWriteCapability>(["initiate_refund"]);
const DELEGATION_INELIGIBLE = new Set<McpWriteCapability>(["correct_order_customer_association", "initiate_refund"]);

function targetFor(capability: McpWriteCapability, input: Record<string, unknown>): string {
  const target = input.id ?? input.productId ?? input.orderReference ?? input.paymentAttemptId ?? input.categoryId ?? "new";
  return `${capability}:${String(target)}`.slice(0, 240);
}

function expectedStateFor(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([key]) => key.startsWith("expected")));
}

function proposalConsequence(capability: McpWriteCapability): string {
  switch (capability) {
    case "update_product_content": return "Changes the stored product fields. Published-product, slug, or category changes can affect storefront visibility and routing.";
    case "set_product_status": return "Changes product storefront availability. Publication still requires a ready image and valid category.";
    case "update_category": return "Changes catalogue taxonomy and may affect product categorization or visibility.";
    case "create_variant": return "Adds a purchasable product option with its initial price. New variant stock starts at zero.";
    case "update_variant_details": return "Changes variant metadata, price, or activation, which can affect future purchase availability.";
    case "adjust_variant_stock": return "Sets on-hand stock to the proposed quantity. Reserved units remain unchanged.";
    case "transition_fulfilment": return "Advances the fulfilment state of an eligible paid order without changing product payment status.";
    case "create_delivery_quote": return "Creates an off-platform delivery quote. Delivery payment remains separate from product payment.";
    case "update_delivery_quote_status": return "Changes the selected delivery quote state and may affect which quote is current.";
    case "record_delivery_payment": return "Records an owner-entered delivery payment event. It does not verify or change product payment.";
    case "update_business_settings": return "Changes public business contact or storefront settings shown to customers.";
    default: return `Applies the stored ${capability.replaceAll("_", " ")} operation.`;
  }
}

function safeFailureCode(error: unknown): string {
  if (error instanceof ConflictException) {
    const response = error.getResponse();
    if (typeof response === "object" && response !== null && "code" in response && typeof response.code === "string" && /^[A-Z0-9_]{1,80}$/.test(response.code)) return response.code;
  }
  if (error instanceof ForbiddenException) return "NOT_AUTHORIZED";
  return "EXECUTION_FAILED";
}

function isStaleFailure(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return typeof response === "object" && response !== null && "code" in response && typeof response.code === "string" &&
    /REVISION_CONFLICT|VERSION_CONFLICT|STATE_CONFLICT|EXPECTED|STALE/.test(response.code);
}

function isRevisionConflict(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return typeof response === "object" && response !== null && "code" in response &&
    ["PRODUCT_REVISION_CONFLICT", "CATEGORY_REVISION_CONFLICT", "VARIANT_REVISION_CONFLICT"].includes(String(response.code));
}

function isExpiredFailure(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return typeof response === "object" && response !== null && "code" in response && response.code === "MCP_ACTION_EXPIRED";
}

@Injectable()
export class McpWriteExecutionCoordinator {
  constructor(
    @Inject(McpPersistenceService) private readonly persistence: McpPersistenceService,
    @Inject(McpWriteAdapters) private readonly adapters: McpWriteAdapters,
  ) {}

  async submit(context: McpIntegrationContext, capability: McpWriteCapability, rawArguments: unknown, idempotencyKey: unknown): Promise<Record<string, unknown>> {
    await this.assertCapabilityEnabled(capability);
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) throw new ConflictException({ code: "MCP_IDEMPOTENCY_KEY_REQUIRED" });
    const input = parseMcpWriteInput(capability, rawArguments) as Record<string, unknown>;
    this.assertScopes(context.scopes, capability);
    if (!MCP_WRITE_CAPABILITIES[capability].externallyExecutable || UNFINISHED_CAPABILITIES.has(capability)) throw new ForbiddenException({ code: "MCP_CAPABILITY_BLOCKED" });
    const snapshot = await this.persistence.actionAuthorizationSnapshot(context.integrationId, context.clientId, MCP_WRITE_CAPABILITIES[capability].requiredScopes);
    if (!snapshot) throw new ForbiddenException({ code: "MCP_ACTION_AUTHORIZATION_CHANGED" });
    const digest = mcpWriteOperationIdentity(capability, input);
    const existing = await this.persistence.findActionByIdempotency(snapshot.ownerAdminId, context.integrationId, context.clientId, capability, idempotencyKey, digest);
    if (existing) return this.replayExisting(existing, context, snapshot, digest);

    let risk: Awaited<ReturnType<McpWriteAdapters["classifyRisk"]>>;
    let proposalCurrentState: Record<string, unknown>;
    try {
      risk = await this.adapters.classifyRisk(capability, input);
      if (risk === "high-impact") throw new ForbiddenException({ code: "MCP_HIGH_IMPACT_POLICY_UNRESOLVED" });
      proposalCurrentState = await this.adapters.proposalState(capability, input);
      if (capability === "adjust_variant_stock" && proposalCurrentState.revision !== input.expectedStockRevision) {
        throw new ConflictException({ code: "STOCK_REVISION_CONFLICT", currentRevision: proposalCurrentState.revision });
      }
    } catch (error) {
      const raced = await this.persistence.findActionByIdempotency(snapshot.ownerAdminId, context.integrationId, context.clientId, capability, idempotencyKey, digest);
      if (raced) return this.replayExisting(raced, context, snapshot, digest);
      throw error;
    }

    const delegated = risk === "sensitive" && !DELEGATION_INELIGIBLE.has(capability) && context.scopes.includes("actions:delegate");
    const reservation = await this.persistence.createActionProposal({
      ownerAdminId: snapshot.ownerAdminId,
      integrationId: context.integrationId,
      oauthClientId: context.clientId,
      capability,
      schemaVersion: 1,
      normalizedArguments: input,
      requestDigest: digest,
      idempotencyKey,
      operationTarget: targetFor(capability, input),
      expectedState: {
        ...expectedStateFor(input),
        ...(Object.keys(proposalCurrentState).length > 0 ? { proposalCurrentState } : {}),
      },
      requiredScopes: [...MCP_WRITE_CAPABILITIES[capability].requiredScopes, ...(delegated ? ["actions:delegate"] : [])],
      authorizationBasis: risk === "routine" ? "integration_scope" : delegated ? "integration_delegated" : "owner_verified",
      grantVersion: snapshot.grantVersion,
      ownerAccessGeneration: snapshot.ownerAccessGeneration,
      writeGateGeneration: snapshot.writeGateGeneration,
      risk,
      expiresAt: new Date(Date.now() + ACTION_LIFETIME_MS),
    });

    if (reservation.replayed) return this.replayExisting(reservation.action, context, snapshot, digest);
    if (reservation.action.status !== "pending" || risk === "sensitive") return this.actionProjection(reservation.action, false);
    return this.execute(reservation.action, context, input, reservation.replayed);
  }

  private replayExisting(action: McpActionRow, context: McpIntegrationContext, snapshot: NonNullable<Awaited<ReturnType<McpPersistenceService["actionAuthorizationSnapshot"]>>>, digest: string): Record<string, unknown> {
    if (action.owner_admin_id !== snapshot.ownerAdminId || action.grant_version !== snapshot.grantVersion ||
      action.owner_access_generation !== snapshot.ownerAccessGeneration || action.write_gate_generation !== snapshot.writeGateGeneration || action.request_digest !== digest ||
      action.required_scopes.some((scope) => !context.scopes.includes(scope as McpScope))) {
      throw new ConflictException({ code: "MCP_ACTION_AUTHORIZATION_CHANGED" });
    }
    if (action.normalized_arguments) this.verifyStoredArguments(action);
    return this.actionProjection(action, true);
  }

  async executeApprovedAction(context: McpIntegrationContext, actionId: string): Promise<Record<string, unknown>> {
    await this.assertWritesEnabled();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actionId)) throw new ConflictException({ code: "MCP_ACTION_UNAVAILABLE" });
    const action = await this.persistence.actionForExecution(actionId.toLowerCase(), context.integrationId, context.clientId);
    if (!action || !action.required_scopes.every((scope) => context.scopes.includes(scope as McpScope))) throw new ConflictException({ code: "MCP_ACTION_UNAVAILABLE" });
    const capability = action.capability as McpWriteCapability;
    if (!MCP_WRITE_CAPABILITIES[capability]?.externallyExecutable || UNFINISHED_CAPABILITIES.has(capability) ||
      !(process.env.MCP_WRITE_CAPABILITIES ?? "").split(",").map((value) => value.trim()).includes(capability)) {
      throw new ServiceUnavailableException({ code: "MCP_CAPABILITY_UNAVAILABLE" });
    }
    if (action.status === "committed") return this.actionProjection(action, true);
    const delegatedPending = action.risk === "sensitive" && action.status === "pending" && action.authorization_basis === "integration_delegated" && context.scopes.includes("actions:delegate") && action.required_scopes.includes("actions:delegate");
    if (action.risk !== "sensitive" || !(action.status === "approved" || delegatedPending)) throw new ConflictException({ code: "MCP_ACTION_APPROVAL_REQUIRED" });
    const input = this.verifyStoredArguments(action);
    return this.execute(action, context, input, false);
  }

  async rejectAction(context: McpIntegrationContext, actionId: string): Promise<Record<string, unknown>> {
    const action = await this.persistence.rejectDelegatedAction(actionId, context.integrationId, context.clientId, context.scopes, this.executionTokenBinding(context));
    if (!action) throw new ConflictException({ code: "MCP_ACTION_UNAVAILABLE" });
    return this.actionProjection(action, false);
  }

  private async execute(action: McpActionRow, context: McpIntegrationContext, input: Record<string, unknown>, replayed: boolean): Promise<Record<string, unknown>> {
    if (action.status === "committed") return this.actionProjection(action, true);
    if (action.status !== "pending" && action.status !== "approved") return this.actionProjection(action, replayed);
    const capability = action.capability as McpWriteCapability;
    let currentRisk: Awaited<ReturnType<McpWriteAdapters["classifyRisk"]>>;
    try {
      currentRisk = await this.adapters.classifyRisk(capability, input);
    } catch (error) {
      const code = error instanceof NotFoundException ? "MCP_ACTION_TARGET_NOT_FOUND" : isRevisionConflict(error) ? safeFailureCode(error) : undefined;
      if (!code) throw error;
      return this.persistStaleClassificationFailure(action, context, replayed, code);
    }
    if (currentRisk !== action.risk) {
      await this.persistence.recordActionFailure(action.id, "stale", "MCP_ACTION_RISK_CHANGED");
      throw new ConflictException({ code: "MCP_ACTION_RISK_CHANGED" });
    }
    const tokenBinding = this.executionTokenBinding(context);
    let claimedAction = action;
    const actor: McpWriteActor = {
      kind: "mcp-integration",
      integrationId: context.integrationId,
      clientId: context.clientId,
      requestId: context.requestId,
      scopes: context.scopes,
      operationIdentity: action.request_digest,
      ...(action.approval_owner_admin_id && action.approved_at && action.verification_evidence?.method === "fresh_password_totp" && typeof action.verification_evidence.verifiedAt === "string"
        ? { trustedOwnerApproval: {
            approvalId: action.id, actionId: action.id, ownerAdminId: action.approval_owner_admin_id,
            approvedAt: new Date(action.approved_at).toISOString(), verifiedAt: action.verification_evidence.verifiedAt,
            operationIdentity: action.request_digest,
          } }
        : {}),
      transactionEntryHook: async (transaction) => {
        const accepted = await this.persistence.beginActionExecution(transaction, {
          actionId: action.id, integrationId: context.integrationId, oauthClientId: context.clientId, scopes: context.scopes,
          ...tokenBinding,
        });
        claimedAction = accepted;
        if (capability === "correct_order_customer_association" && (!actor.trustedOwnerApproval || accepted.approval_owner_admin_id !== actor.trustedOwnerApproval.ownerAdminId ||
          accepted.id !== actor.trustedOwnerApproval.actionId || accepted.request_digest !== actor.trustedOwnerApproval.operationIdentity ||
          !accepted.approved_at || new Date(accepted.approved_at).toISOString() !== actor.trustedOwnerApproval.approvedAt ||
          accepted.verification_evidence?.verifiedAt !== actor.trustedOwnerApproval.verifiedAt)) {
          throw new ConflictException({ code: "MCP_ACTION_OWNER_VERIFICATION_REQUIRED" });
        }
      },
      transactionResultProjector: (result) => projectMcpWriteResult(capability, result, input),
      transactionHook: async (transaction, result) => {
        if (!result) throw new ConflictException({ code: "MCP_ACTION_RESULT_MISSING" });
        await this.persistence.completeActionExecution(transaction, claimedAction, result, tokenBinding);
      },
    };
    try {
      const result = await this.adapters.execute(capability, input, actor);
      if (result.outcome === "blocked") {
        await this.persistence.recordActionFailure(action.id, "failed", result.reason ?? "CAPABILITY_BLOCKED");
        throw new ForbiddenException({ code: result.reason ?? "MCP_CAPABILITY_BLOCKED" });
      }
      const saved = await this.persistence.actionForExecution(action.id, context.integrationId, context.clientId);
      return this.actionProjection(saved ?? action, replayed);
    } catch (error) {
      const latest = await this.persistence.actionForExecution(action.id, context.integrationId, context.clientId).catch(() => undefined);
      if (latest?.status === "committed") return this.actionProjection(latest, true);
      const code = safeFailureCode(error);
      await this.persistence.recordActionFailure(action.id, isExpiredFailure(error) ? "expired" : isStaleFailure(error) ? "stale" : "failed", code).catch(() => undefined);
      throw error;
    }
  }

  private async persistStaleClassificationFailure(action: McpActionRow, context: McpIntegrationContext, replayed: boolean, code: string): Promise<Record<string, unknown>> {
    const latest = await this.persistence.actionForExecution(action.id, context.integrationId, context.clientId);
    if (latest?.status === "committed") return this.actionProjection(latest, true);
    await this.persistence.recordActionFailure(action.id, "stale", code);
    const terminal = await this.persistence.actionForExecution(action.id, context.integrationId, context.clientId);
    if (terminal) return this.actionProjection(terminal, replayed);
    throw new ConflictException({ code });
  }

  private verifyStoredArguments(action: McpActionRow): Record<string, unknown> {
    if (!action.normalized_arguments) throw new ConflictException({ code: "MCP_ACTION_ARGUMENTS_UNAVAILABLE" });
    const capability = action.capability as McpWriteCapability;
    const input = parseMcpWriteInput(capability, action.normalized_arguments) as Record<string, unknown>;
    if (mcpWriteOperationIdentity(capability, input) !== action.request_digest) throw new ConflictException({ code: "MCP_ACTION_DIGEST_MISMATCH" });
    return input;
  }

  private actionProjection(action: McpActionRow, replayed: boolean): Record<string, unknown> {
    return {
      actionId: action.id,
      status: action.status,
      risk: action.risk,
      expiresAt: action.expires_at,
      authorizationBasis: action.authorization_basis,
      ...(action.status === "pending" ? { proposal: { operation: action.capability.replaceAll("_", " "), target: action.operation_target, changes: action.normalized_arguments, currentState: action.expected_state.proposalCurrentState ?? null, consequence: proposalConsequence(action.capability as McpWriteCapability), expiresAt: action.expires_at } } : {}),
      ...(action.status === "pending" && action.risk !== "routine" && action.authorization_basis === "owner_verified" ? { approvalUrl: `/mcp/approvals/${action.id}` } : {}),
      ...(action.status === "committed" ? { result: projectMcpWriteResult(action.capability as McpWriteCapability, action.safe_result) } : {}),
      ...(action.safe_failure_code ? { failureCode: action.safe_failure_code } : {}),
      ...(replayed ? { replayed: true } : {}),
    };
  }

  private executionTokenBinding(context: McpIntegrationContext): McpExecutionTokenBinding {
    if (!context.accessTokenRecordId || !/^[a-f0-9]{64}$/.test(context.accessTokenRecordId) || !context.providerGrantId ||
      !context.providerGrantRecordId || !/^[a-f0-9]{64}$/.test(context.providerGrantRecordId) || !context.resourceAudience) {
      throw new ForbiddenException({ code: "MCP_ACTION_TOKEN_BINDING_INVALID" });
    }
    return {
      accessTokenRecordId: context.accessTokenRecordId,
      providerGrantId: context.providerGrantId,
      providerGrantRecordId: context.providerGrantRecordId,
      resourceAudience: context.resourceAudience,
    };
  }

  private assertScopes(scopes: readonly McpScope[], capability: McpWriteCapability): void {
    if (MCP_WRITE_CAPABILITIES[capability].requiredScopes.some((scope) => !scopes.includes(scope))) throw new ForbiddenException({ code: "MCP_WRITE_NOT_AUTHORIZED" });
  }

  private async assertCapabilityEnabled(capability: McpWriteCapability): Promise<void> {
    await this.assertWritesEnabled();
    if (UNFINISHED_CAPABILITIES.has(capability)) throw new ForbiddenException({ code: "MCP_CAPABILITY_BLOCKED" });
    const enabled = new Set((process.env.MCP_WRITE_CAPABILITIES ?? "").split(",").map((value) => value.trim()).filter(Boolean));
    if (!enabled.has(capability)) throw new ServiceUnavailableException({ code: "MCP_CAPABILITY_UNAVAILABLE" });
  }

  private async assertWritesEnabled(): Promise<void> {
    if (process.env.MCP_EXTERNAL_WRITES_ENABLED !== "true") throw new ServiceUnavailableException({ code: "MCP_WRITES_DISABLED" });
    const gate = await this.persistence.writeGateState();
    if (!gate.enabled) throw new ServiceUnavailableException({ code: "MCP_WRITES_DISABLED" });
  }
}
