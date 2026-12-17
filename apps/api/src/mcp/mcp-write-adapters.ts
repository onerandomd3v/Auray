import { ConflictException, Inject, Injectable } from "@nestjs/common";
import { CatalogueService } from "../catalogue/catalogue.service.js";
import { FulfilmentService } from "../commerce/fulfilment.service.js";
import { BusinessSettingsService } from "../settings/business-settings.service.js";
import { CustomersService } from "../customers/customers.service.js";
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

const safeResultFields: Readonly<Record<McpWriteCapability, readonly string[]>> = {
  create_product_draft: ["id", "status", "revision"],
  update_product_content: ["id", "status", "revision"],
  set_product_status: ["id", "status", "revision", "unchanged"],
  create_category: ["id", "revision"],
  update_category: ["id", "revision"],
  create_variant: ["id", "productId", "revision"],
  update_variant_details: ["id", "productId", "priceKobo", "isActive", "revision"],
  adjust_variant_stock: ["variantId", "beforeOnHand", "onHand", "reserved", "available", "revision"],
  transition_fulfilment: ["orderReference", "fulfilmentStatus", "version", "unchanged"],
  create_delivery_quote: ["id", "orderId", "amountKobo", "currency", "status"],
  update_delivery_quote_status: ["id", "status"],
  record_delivery_payment: ["id", "quoteId", "status", "unchanged"],
  correct_order_customer_association: ["orderReference", "customerId"],
  initiate_refund: ["id", "amountKobo", "currency", "status"],
  update_business_settings: ["version"],
};

export function projectMcpWriteResult(capability: McpWriteCapability, value: unknown, normalizedInput?: Record<string, unknown>): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const fields = safeResultFields[capability];
  if (!fields) return {};
  const projected = Object.fromEntries(fields.filter((field) => Object.hasOwn(source, field)).map((field) => [field, source[field]]));
  if (capability === "record_delivery_payment" && normalizedInput) projected.quoteId = normalizedInput.quoteId ?? null;
  return projected;
}

/**
 * Typed application-service adapters used by the MCP execution coordinator. This
 * provider does not expose a transport or bypass the shared execution boundary.
 */
@Injectable()
export class McpWriteAdapters {
  constructor(
    @Inject(CatalogueService) private readonly catalogue: CatalogueService,
    @Inject(FulfilmentService) private readonly fulfilment: FulfilmentService,
    @Inject(BusinessSettingsService) private readonly settings: BusinessSettingsService,
    @Inject(CustomersService) private readonly customers: CustomersService,
  ) {}

  async execute(capability: McpWriteCapability, rawInput: unknown, actor: McpWriteActor): Promise<McpWriteExecutionResult> {
    const input = MCP_WRITE_SCHEMAS[capability].parse(rawInput) as Record<string, unknown>;
    assertMcpWriteScopes(actor, capability);
    const operationIdentity = mcpWriteOperationIdentity(capability, input);
    const executionActor = { ...actor, operationIdentity };
    const risk = await this.classifyRisk(capability, input);

    if (capability === "correct_order_customer_association") {
      const saved = await this.customers.correctAssociation({
        orderReference: String(input.orderReference), expectedCustomerId: input.expectedCustomerId as string | null,
        targetCustomerId: input.targetCustomerId as string | undefined, createSeparateProfile: input.createSeparateProfile as boolean | undefined,
        reasonCode: String(input.reasonCode), mcpActor: executionActor,
      });
      return committed(capability, operationIdentity, risk, { orderReference: saved.orderReference, customerId: saved.customerId });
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
        return committed(capability, operationIdentity, risk, { id: saved.id, status: saved.status, revision: Number(saved.revision), unchanged: saved.unchanged === true });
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
        return committed(capability, operationIdentity, risk, { id: saved.id, productId: saved.productId, priceKobo: saved.priceKobo, isActive: saved.isActive, revision: Number(saved.revision) });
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
        return committed(capability, operationIdentity, risk, { id: saved.id, orderId: saved.orderId, amountKobo: String(saved.amountKobo), currency: saved.currency, status: saved.status });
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

  async classifyRisk(capability: McpWriteCapability, rawInput: unknown): Promise<McpWriteRisk> {
    const input = MCP_WRITE_SCHEMAS[capability].parse(rawInput) as Record<string, unknown>;
    if (capability === "update_product_content") {
      const current = await this.catalogue.adminProduct(String(input.id));
      if (Number(input.expectedRevision) !== current.revision) throw new ConflictException({ code: "PRODUCT_REVISION_CONFLICT", currentRevision: current.revision });
      const patch = input.patch as Record<string, unknown>;
      return current.status === "published" || patch.categoryId !== undefined && patch.categoryId !== current.categoryId || patch.slug !== undefined && patch.slug !== current.slug
        ? "sensitive" : "routine";
    }
    if (capability === "update_variant_details") {
      const current = await this.catalogue.adminVariant(String(input.id));
      if (Number(input.expectedRevision) !== current.revision) throw new ConflictException({ code: "VARIANT_REVISION_CONFLICT", currentRevision: current.revision });
      const patch = input.patch as Record<string, unknown>;
      return patch.priceKobo !== undefined && String(patch.priceKobo) !== String(current.priceKobo) || patch.isActive !== undefined && patch.isActive !== current.isActive
        ? "sensitive" : "routine";
    }
    if (capability === "update_category") {
      const current = await this.catalogue.adminCategory(String(input.id));
      if (Number(input.expectedRevision) !== current.revision) throw new ConflictException({ code: "CATEGORY_REVISION_CONFLICT", currentRevision: current.revision });
      const patch = input.patch as Record<string, unknown>;
      const relationshipChange = patch.parentId !== undefined && patch.parentId !== current.parentId;
      const activationChange = patch.isActive !== undefined && patch.isActive !== current.isActive;
      if (relationshipChange || activationChange) return "sensitive";
      return "routine";
    }
    return MCP_WRITE_CAPABILITIES[capability].risk;
  }

  async proposalState(capability: McpWriteCapability, rawInput: unknown): Promise<Record<string, unknown>> {
    const input = MCP_WRITE_SCHEMAS[capability].parse(rawInput) as Record<string, unknown>;
    if (capability === "adjust_variant_stock") {
      return this.catalogue.adminVariantStock(String(input.id));
    }
    return {};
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
