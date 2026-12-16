import { CatalogueService } from "../catalogue/catalogue.service.js";
import { FulfilmentService } from "../commerce/fulfilment.service.js";
import { BusinessSettingsService } from "../settings/business-settings.service.js";
import {
  assertMcpWriteScopes,
  MCP_WRITE_CAPABILITIES,
  MCP_WRITE_SCHEMAS,
  mcpWriteOperationIdentity,
  type McpWriteActor,
  type McpWriteCapability,
  type McpWriteRisk,
} from "./mcp-write-capabilities.js";

export type McpWriteExecutionResult = Readonly<{
  capability: McpWriteCapability;
  operationIdentity: string;
  risk: McpWriteRisk;
  outcome: "committed" | "blocked";
  result?: Readonly<Record<string, unknown>>;
  reason?: "OWNER_VERIFICATION_REQUIRED" | "SHARED_EXECUTION_SAFEGUARDS_REQUIRED";
}>;

/**
 * Internal application-service adapters for isolated tests and the future COD-494
 * coordinator. This provider is intentionally absent from McpModule and its
 * Streamable HTTP tool registry.
 */
export class McpWriteAdapters {
  constructor(
    private readonly catalogue: CatalogueService,
    private readonly fulfilment: FulfilmentService,
    private readonly settings: BusinessSettingsService,
  ) {}

  async execute(capability: McpWriteCapability, rawInput: unknown, actor: McpWriteActor): Promise<McpWriteExecutionResult> {
    const input = MCP_WRITE_SCHEMAS[capability].parse(rawInput) as Record<string, unknown>;
    assertMcpWriteScopes(actor, capability);
    const operationIdentity = mcpWriteOperationIdentity(capability, input);
    const executionActor = { ...actor, operationIdentity };
    const risk = await this.classify(capability, input);

    if (capability === "correct_order_customer_association") {
      return { capability, operationIdentity, risk, outcome: "blocked", reason: "OWNER_VERIFICATION_REQUIRED" };
    }
    if (capability === "initiate_refund") {
      return { capability, operationIdentity, risk, outcome: "blocked", reason: "SHARED_EXECUTION_SAFEGUARDS_REQUIRED" };
    }

    switch (capability) {
      case "create_product_draft": {
        const saved = await this.catalogue.adminProductCreate(input, executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, status: saved.status, revision: Number(saved.revision) });
      }
      case "update_product_content": {
        const saved = await this.catalogue.adminProductUpdate(String(input.id), input.patch as Record<string, unknown>, Number(input.expectedRevision), executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, status: saved.status, revision: Number(saved.revision) });
      }
      case "set_product_status": {
        const saved = await this.catalogue.adminProductStatus(String(input.id), String(input.status), Number(input.expectedRevision), String(input.expectedStatus), executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, status: saved.status, revision: Number(saved.revision), unchanged: Number(saved.revision) === Number(input.expectedRevision) });
      }
      case "create_category": {
        const saved = await this.catalogue.adminCategoryCreate(input, executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, revision: Number(saved.revision) });
      }
      case "update_category": {
        const saved = await this.catalogue.adminCategoryUpdate(String(input.id), input.patch as Record<string, unknown>, Number(input.expectedRevision), executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, revision: Number(saved.revision) });
      }
      case "create_variant": {
        const saved = await this.catalogue.adminVariantCreate(String(input.productId), input, Number(input.expectedProductRevision), executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, productId: saved.productId, revision: Number(saved.revision) });
      }
      case "update_variant_details": {
        const saved = await this.catalogue.adminVariantUpdate(String(input.id), input.patch as Record<string, unknown>, Number(input.expectedRevision), executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, productId: saved.productId, revision: Number(saved.revision) });
      }
      case "adjust_variant_stock": {
        const saved = await this.catalogue.adjustVariantStock(String(input.id), Number(input.onHand), Number(input.expectedStockRevision), String(input.reason), executionActor);
        return committed(capability, operationIdentity, risk, saved);
      }
      case "transition_fulfilment": {
        const saved = await this.fulfilment.transition(String(input.orderReference), input.status as never, null, String(input.expectedVersion), executionActor);
        return committed(capability, operationIdentity, risk, { orderReference: saved.orderReference, fulfilmentStatus: saved.fulfilmentStatus, version: saved.version, unchanged: saved.unchanged });
      }
      case "create_delivery_quote": {
        const expected = deliveryState(input);
        const saved = await this.fulfilment.createQuote(String(input.orderReference), { amountKobo: Number(input.amountKobo), notes: input.notes as string | null | undefined }, null, expected, executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, amountKobo: String(saved.amountKobo), currency: saved.currency, status: saved.status });
      }
      case "update_delivery_quote_status": {
        const expected = deliveryState(input);
        const saved = await this.fulfilment.updateQuote(String(input.orderReference), String(input.quoteId), input.status as never, null, expected, String(input.expectedStatus) as never, executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, status: saved.status });
      }
      case "record_delivery_payment": {
        const expected = deliveryState(input);
        const saved = await this.fulfilment.recordDeliveryPayment(String(input.orderReference), { quoteId: input.quoteId as string | null | undefined, status: input.status as never, notes: input.notes as string | null | undefined }, null, expected, executionActor);
        return committed(capability, operationIdentity, risk, { id: saved.id, quoteId: input.quoteId ?? null, status: saved.status, unchanged: saved.unchanged });
      }
      case "update_business_settings": {
        const saved = await this.settings.update(input as never, executionActor);
        return committed(capability, operationIdentity, risk, { version: saved.version });
      }
    }
  }

  private async classify(capability: McpWriteCapability, input: Record<string, unknown>): Promise<McpWriteRisk> {
    if (capability === "update_product_content") {
      const current = await this.catalogue.adminProduct(String(input.id));
      const patch = input.patch as Record<string, unknown>;
      return current.status === "published" || patch.categoryId !== undefined && patch.categoryId !== current.categoryId || patch.slug !== undefined && patch.slug !== current.slug
        ? "sensitive" : "routine";
    }
    if (capability === "update_variant_details") {
      const current = await this.catalogue.adminVariant(String(input.id));
      const patch = input.patch as Record<string, unknown>;
      return patch.priceKobo !== undefined && String(patch.priceKobo) !== String(current.priceKobo) || patch.isActive !== undefined && patch.isActive !== current.isActive
        ? "sensitive" : "routine";
    }
    if (capability === "update_category") {
      const current = await this.catalogue.adminCategory(String(input.id));
      const patch = input.patch as Record<string, unknown>;
      const relationshipChange = patch.parentId !== undefined && patch.parentId !== current.parentId;
      const activationChange = patch.isActive !== undefined && patch.isActive !== current.isActive;
      if (relationshipChange || activationChange) return "sensitive";
      return "routine";
    }
    return MCP_WRITE_CAPABILITIES[capability].risk;
  }
}

function deliveryState(input: Record<string, unknown>) {
  return {
    expectedVersion: String(input.expectedVersion),
    expectedQuote: input.expectedCurrentQuote as { id: string; status: "quoted" | "accepted" | "declined" | "superseded" } | null,
    expectedPayment: input.expectedCurrentPayment as { id: string; status: "unpaid" | "paid" | "waived" | "refunded" } | null,
  };
}

function committed(capability: McpWriteCapability, operationIdentity: string, risk: McpWriteRisk, result: Record<string, unknown>): McpWriteExecutionResult {
  return { capability, operationIdentity, risk, outcome: "committed", result };
}
