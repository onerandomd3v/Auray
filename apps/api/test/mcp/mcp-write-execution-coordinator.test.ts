import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { McpWriteExecutionCoordinator } from "../../src/mcp/mcp-write-execution-coordinator.js";
import type { McpIntegrationContext } from "../../src/mcp/mcp-analytics-tools.js";
import type { McpActionRow } from "../../src/mcp/mcp-persistence.service.js";
import { mcpWriteOperationIdentity } from "../../src/mcp/mcp-write-capabilities.js";
import { projectMcpWriteResult } from "../../src/mcp/mcp-write-adapters.js";

const actionId = "00000000-0000-4000-8000-000000000001";
const integrationId = "00000000-0000-4000-8000-000000000002";
const clientId = "https://agent.example.test/mcp";
const context: McpIntegrationContext = {
  integrationId,
  clientId,
  scopes: ["catalogue:write"],
  requestId: "request_12345678",
  accessTokenRecordId: "a".repeat(64),
  providerGrantId: "test-provider-grant",
  providerGrantRecordId: "b".repeat(64),
  resourceAudience: "https://api.example.test/mcp",
};

function action(overrides: Partial<McpActionRow> = {}): McpActionRow {
  return {
    id: actionId,
    owner_admin_id: 1,
    integration_id: integrationId,
    oauth_client_id: clientId,
    capability: "update_product_content",
    schema_version: 1,
    normalized_arguments: { id: "00000000-0000-4000-8000-000000000003", expectedRevision: 4, patch: { description: "Revised" } },
    request_digest: "",
    idempotency_key: "test-idempotency-key-01",
    operation_target: "update_product_content:00000000-0000-4000-8000-000000000003",
    expected_state: { expectedRevision: 4 },
    required_scopes: ["catalogue:write"],
    grant_version: 1,
    owner_access_generation: 1,
    write_gate_generation: 1,
    risk: "sensitive",
    status: "approved",
    authorization_basis: "owner_verified",
    approval_owner_admin_id: 1,
    approved_at: new Date("2026-01-01T00:00:00.000Z"),
    verification_evidence: { method: "fresh_password_totp", verifiedAt: "2026-01-01T00:00:00.000Z" },
    expires_at: new Date("2027-01-01T00:00:00.000Z"),
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    updated_at: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  } as McpActionRow;
}

test("sensitive submission persists a proposal and does not call the domain mutation", async () => {
  const proposal = action({ status: "pending", approval_owner_admin_id: null, approved_at: null, verification_evidence: null });
  let mutationCount = 0;
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionAuthorizationSnapshot: async () => ({ ownerAdminId: 1, grantVersion: 1, ownerAccessGeneration: 1, writeGateGeneration: 1 }),
    findActionByIdempotency: async () => undefined,
    createActionProposal: async () => ({ action: proposal, replayed: false }),
  };
  const adapters = {
    classifyRisk: async () => "sensitive",
    proposalState: async () => ({}),
    execute: async () => { mutationCount += 1; return { outcome: "committed", risk: "sensitive", result: {} }; },
  };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = "update_product_content";
  try {
    const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
    const result = await coordinator.submit(context, "update_product_content", proposal.normalized_arguments, "test-idempotency-key-01");
    assert.equal(result.status, "pending");
    assert.equal(result.risk, "sensitive");
    assert.equal(result.approvalUrl, `/mcp/approvals/${actionId}`);
    assert.equal(mutationCount, 0);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

test("explicit delegation creates a frozen conversational proposal without an Admin approval route", async () => {
  const delegatedContext = { ...context, scopes: ["catalogue:write", "actions:delegate"] };
  let proposalInput: Record<string, unknown> | undefined;
  const proposal = action({ status: "pending", authorization_basis: "integration_delegated", required_scopes: ["catalogue:write", "actions:delegate"], approval_owner_admin_id: null, approved_at: null, verification_evidence: null });
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionAuthorizationSnapshot: async () => ({ ownerAdminId: 1, grantVersion: 1, ownerAccessGeneration: 1, writeGateGeneration: 1 }),
    findActionByIdempotency: async () => undefined,
    createActionProposal: async (input: Record<string, unknown>) => { proposalInput = input; return { action: proposal, replayed: false }; },
  };
  const adapters = { classifyRisk: async () => "sensitive", proposalState: async () => ({ status: "published", revision: 4 }), execute: async () => { throw new Error("proposal must not execute"); } };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true"; process.env.MCP_WRITE_CAPABILITIES = "update_product_content";
  try {
    const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
    const result = await coordinator.submit(delegatedContext, "update_product_content", proposal.normalized_arguments, "test-delegated-proposal-01");
    assert.equal(result.status, "pending");
    assert.equal(result.authorizationBasis, "integration_delegated");
    assert.equal(result.approvalUrl, undefined);
    assert.equal((result.proposal as Record<string, unknown>).target, proposal.operation_target);
    assert.deepEqual(proposalInput?.requiredScopes, ["catalogue:write", "actions:delegate"]);
    assert.equal(proposalInput?.authorizationBasis, "integration_delegated");
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

test("stock proposal stores observed quantities and rejects stale proposal revisions", async () => {
  let proposalInput: Record<string, unknown> | undefined;
  let mutationCount = 0;
  const proposal = action({
    status: "pending",
    capability: "adjust_variant_stock",
    normalized_arguments: { id: "00000000-0000-4000-8000-000000000003", expectedStockRevision: 6, onHand: 10, reason: "Counted" },
    required_scopes: ["inventory:adjust", "inventory:read"],
    expected_state: { expectedStockRevision: 6, proposalCurrentState: { onHand: 8, reserved: 3, available: 5, revision: 6 } },
    approval_owner_admin_id: null,
    approved_at: null,
    verification_evidence: null,
  });
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionAuthorizationSnapshot: async () => ({ ownerAdminId: 1, grantVersion: 1, ownerAccessGeneration: 1, writeGateGeneration: 1 }),
    findActionByIdempotency: async () => undefined,
    createActionProposal: async (input: Record<string, unknown>) => { proposalInput = input; return { action: proposal, replayed: false }; },
  };
  const adapters = {
    classifyRisk: async () => "sensitive",
    proposalState: async () => ({ onHand: 8, reserved: 3, available: 5, revision: 6 }),
    execute: async () => { mutationCount += 1; return { outcome: "committed", risk: "sensitive", result: {} }; },
  };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = "adjust_variant_stock";
  try {
    const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
    const stockContext = { ...context, scopes: ["inventory:adjust", "inventory:read"] };
    const result = await coordinator.submit(stockContext, "adjust_variant_stock", proposal.normalized_arguments, "test-stock-idempotency-01");
    assert.equal(result.status, "pending");
    assert.deepEqual((proposalInput?.expectedState as Record<string, unknown>).proposalCurrentState, { onHand: 8, reserved: 3, available: 5, revision: 6 });
    assert.equal(mutationCount, 0);
    await assert.rejects(
      coordinator.submit(stockContext, "adjust_variant_stock", { ...proposal.normalized_arguments, expectedStockRevision: 5 }, "test-stock-idempotency-02"),
      (error: unknown) => error instanceof ConflictException,
    );
    assert.equal(mutationCount, 0);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

test("committed stock idempotency replay precedes mutable target and revision checks", async () => {
  const input = { id: "00000000-0000-4000-8000-000000000003", expectedStockRevision: 6, onHand: 10, reason: "Counted" };
  const saved = action({ capability: "adjust_variant_stock", status: "committed", normalized_arguments: input,
    required_scopes: ["inventory:adjust", "inventory:read"], request_digest: mcpWriteOperationIdentity("adjust_variant_stock", input),
    safe_result: { variantId: input.id, beforeOnHand: 8, onHand: 10, reserved: 3, available: 7, revision: 7 } });
  let mutableReads = 0;
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionAuthorizationSnapshot: async () => ({ ownerAdminId: 1, grantVersion: 1, ownerAccessGeneration: 1, writeGateGeneration: 1 }),
    findActionByIdempotency: async () => saved,
    createActionProposal: async () => { throw new Error("replay must not reserve another proposal"); },
  };
  const adapters = { classifyRisk: async () => { mutableReads += 1; throw new Error("target is no longer available"); }, proposalState: async () => { mutableReads += 1; throw new Error("revision advanced"); } };
  const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true"; process.env.MCP_WRITE_CAPABILITIES = "adjust_variant_stock";
  try {
    const result = await coordinator.submit({ ...context, scopes: ["inventory:adjust", "inventory:read"] }, "adjust_variant_stock", input, saved.idempotency_key);
    assert.equal(result.status, "committed"); assert.equal(result.replayed, true);
    assert.deepEqual(result.result, saved.safe_result);
    assert.equal(mutableReads, 0);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

test("persisted action projections retain authoritative fields and exclude catalogue stock", () => {
  assert.deepEqual(projectMcpWriteResult("set_product_status", { id: "p", status: "published", revision: 8, unchanged: true }),
    { id: "p", status: "published", revision: 8, unchanged: true });
  assert.deepEqual(projectMcpWriteResult("record_delivery_payment", { id: "e", status: "paid", unchanged: false }, { quoteId: null }),
    { id: "e", status: "paid", unchanged: false, quoteId: null });
  assert.deepEqual(projectMcpWriteResult("create_variant", { id: "v", productId: "p", revision: 1, onHand: 0 }),
    { id: "v", productId: "p", revision: 1 });
  assert.deepEqual(projectMcpWriteResult("update_variant_details", { id: "v", productId: "p", priceKobo: "500", isActive: true, revision: 2, onHand: 7 }),
    { id: "v", productId: "p", priceKobo: "500", isActive: true, revision: 2 });
  assert.deepEqual(projectMcpWriteResult("adjust_variant_stock", { variantId: "v", onHand: 7, reserved: 2, available: 5, revision: 3 }),
    { variantId: "v", onHand: 7, reserved: 2, available: 5, revision: 3 });
});

test("approved execution rechecks the deployment capability allowlist", async () => {
  let actionLookupCount = 0;
  let mutationCount = 0;
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionForExecution: async () => { actionLookupCount += 1; return action(); },
  };
  const adapters = {
    classifyRisk: async () => "sensitive",
    execute: async () => { mutationCount += 1; return { outcome: "committed", risk: "sensitive", result: {} }; },
  };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = "";
  try {
    const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
    await assert.rejects(coordinator.executeApprovedAction(context, actionId), ServiceUnavailableException);
    assert.equal(actionLookupCount, 1);
    assert.equal(mutationCount, 0);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

for (const code of ["PRODUCT_REVISION_CONFLICT", "CATEGORY_REVISION_CONFLICT", "VARIANT_REVISION_CONFLICT"]) {
  for (const proposalKind of ["delegated pending", "independently approved"] as const) {
    test(`${proposalKind} execution persists ${code} as stale`, async () => {
      const delegated = proposalKind === "delegated pending";
      const requiredScopes = delegated ? ["catalogue:write", "actions:delegate"] : ["catalogue:write"];
      const current = action({ status: delegated ? "pending" : "approved", authorization_basis: delegated ? "integration_delegated" : "owner_verified",
        required_scopes: requiredScopes, approval_owner_admin_id: delegated ? null : 1, approved_at: delegated ? null : new Date(),
        verification_evidence: delegated ? null : { method: "fresh_password_totp", verifiedAt: new Date().toISOString() },
        request_digest: mcpWriteOperationIdentity("update_product_content", action().normalized_arguments!) });
      let savedCode: string | undefined;
      const persistence = {
        writeGateState: async () => ({ enabled: true }),
        actionForExecution: async () => current,
        recordStaleClassificationFailure: async (_id: string, identity: unknown, failureCode: string) => {
          assert.equal((identity as { accessTokenRecordId: string }).accessTokenRecordId, "a".repeat(64));
          savedCode = failureCode;
          return action({ ...current, status: "stale", safe_failure_code: savedCode });
        },
      };
      const adapters = { classifyRisk: async () => { throw new ConflictException({ code }); }, execute: async () => { throw new Error("must not execute"); } };
      const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
      const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
      process.env.MCP_EXTERNAL_WRITES_ENABLED = "true"; process.env.MCP_WRITE_CAPABILITIES = "update_product_content";
      try {
        const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
        const result = await coordinator.executeApprovedAction({ ...context, scopes: requiredScopes }, actionId);
        assert.equal(result.status, "stale");
        assert.equal(result.failureCode, code);
        assert.equal(savedCode, code);
      } finally {
        if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
        if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
      }
    });
  }
}

test("a concurrent commit wins over a revision conflict during execution classification", async () => {
  const committed = action({ status: "committed", safe_result: { id: "product" } });
  const approved = action({ request_digest: mcpWriteOperationIdentity("update_product_content", action().normalized_arguments!) });
  let recordCalls = 0, classificationCalls = 0;
  const persistence = { writeGateState: async () => ({ enabled: true }), actionForExecution: async () => approved,
    recordStaleClassificationFailure: async () => { recordCalls += 1; return committed; } };
  const adapters = { classifyRisk: async () => { classificationCalls += 1; throw new ConflictException({ code: "PRODUCT_REVISION_CONFLICT" }); } };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED, priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true"; process.env.MCP_WRITE_CAPABILITIES = "update_product_content";
  try {
    const result = await new McpWriteExecutionCoordinator(persistence as never, adapters as never).executeApprovedAction(context, actionId);
    assert.equal(result.status, "committed"); assert.equal(result.replayed, true); assert.equal(recordCalls, 1); assert.equal(classificationCalls, 1);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

for (const terminalState of ["rejected", "expired", "revoked"] as const) {
  test(`a concurrent ${terminalState} state is preserved over an execution-time revision conflict`, async () => {
    const terminal = action({ status: terminalState });
    let lookups = 0, recordCalls = 0;
    const persistence = { writeGateState: async () => ({ enabled: true }),
      actionForExecution: async () => { lookups += 1; return lookups === 1 ? action({ request_digest: mcpWriteOperationIdentity("update_product_content", action().normalized_arguments!) }) : terminal; },
      recordStaleClassificationFailure: async () => { recordCalls += 1; return terminal; } };
    const adapters = { classifyRisk: async () => { throw new ConflictException({ code: "PRODUCT_REVISION_CONFLICT" }); } };
    const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED, priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
    process.env.MCP_EXTERNAL_WRITES_ENABLED = "true"; process.env.MCP_WRITE_CAPABILITIES = "update_product_content";
    try {
      const result = await new McpWriteExecutionCoordinator(persistence as never, adapters as never).executeApprovedAction(context, actionId);
      assert.equal(result.status, terminalState);
      assert.equal(recordCalls, 1, "the persistence operation returns the existing terminal state without replacing it");
    } finally {
      if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
      if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
    }
  });
}

test("transient classification errors are not recorded as stale", async () => {
  const validAction = action({ request_digest: mcpWriteOperationIdentity("update_product_content", action().normalized_arguments!) });
  const persistence = { writeGateState: async () => ({ enabled: true }), actionForExecution: async () => validAction, recordStaleClassificationFailure: async () => { throw new Error("must not persist"); } };
  const failure = new Error("database unavailable");
  const adapters = { classifyRisk: async () => { throw failure; } };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED, priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true"; process.env.MCP_WRITE_CAPABILITIES = "update_product_content";
  try {
    await assert.rejects(new McpWriteExecutionCoordinator(persistence as never, adapters as never).executeApprovedAction(context, actionId), (error: unknown) => error === failure);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

test("delegated rejection passes the authenticated exact bearer and grant binding to persistence", async () => {
  let received: unknown[] | undefined;
  const persistence = { rejectDelegatedAction: async (...args: unknown[]) => { received = args; return action({ status: "rejected", authorization_basis: "integration_delegated", required_scopes: ["catalogue:write", "actions:delegate"] }); } };
  const bearerContext = { ...context, scopes: ["catalogue:write", "actions:delegate"], accessTokenRecordId: "a".repeat(64),
    providerGrantId: "grant-123", providerGrantRecordId: "b".repeat(64), resourceAudience: "https://api.example.test/mcp" };
  await new McpWriteExecutionCoordinator(persistence as never, {} as never).rejectAction(bearerContext, actionId);
  assert.deepEqual(received, [actionId, integrationId, clientId, bearerContext.scopes, {
    accessTokenRecordId: "a".repeat(64), providerGrantId: "grant-123", providerGrantRecordId: "b".repeat(64), resourceAudience: "https://api.example.test/mcp",
  }]);
});
