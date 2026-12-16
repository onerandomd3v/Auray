import assert from "node:assert/strict";
import test from "node:test";
import { McpWriteAdapters } from "../src/mcp/mcp-write-adapters.js";
import {
  assertMcpWriteScopes,
  MCP_WRITE_CAPABILITIES,
  MCP_WRITE_SCHEMAS,
  mcpWriteOperationIdentity,
  parseMcpWriteInput,
  type McpWriteActor,
} from "../src/mcp/mcp-write-capabilities.js";

const id = "00000000-0000-4000-8000-000000000001";
const actor: McpWriteActor = {
  kind: "mcp-integration",
  integrationId: "00000000-0000-4000-8000-000000000002",
  clientId: "https://agent.example.test/mcp",
  requestId: "request_12345678",
  scopes: ["catalogue:write", "inventory:adjust", "inventory:read", "customers:correct", "refunds:initiate"],
};

test("all fifteen approved write capabilities have strict schemas and remain externally disabled", () => {
  const names = [
    "create_product_draft", "update_product_content", "set_product_status", "create_category", "update_category",
    "create_variant", "update_variant_details", "adjust_variant_stock", "transition_fulfilment", "create_delivery_quote",
    "update_delivery_quote_status", "record_delivery_payment", "correct_order_customer_association", "initiate_refund", "update_business_settings",
  ];
  assert.deepEqual(Object.keys(MCP_WRITE_SCHEMAS), names);
  assert.deepEqual(Object.keys(MCP_WRITE_CAPABILITIES), names);
  assert.ok(Object.values(MCP_WRITE_CAPABILITIES).every((definition) => definition.externallyExecutable === false));
  assert.deepEqual(MCP_WRITE_CAPABILITIES.adjust_variant_stock.requiredScopes, ["inventory:adjust", "inventory:read"]);
});

test("strict write schemas reject unsupported fields and separate stock from variant metadata", () => {
  assert.throws(() => parseMcpWriteInput("update_variant_details", { id, expectedRevision: 1, patch: { onHand: 7 } }));
  assert.throws(() => parseMcpWriteInput("create_product_draft", { categoryId: id, slug: "linen-top", name: "Linen top", status: "published" }));
  assert.throws(() => parseMcpWriteInput("adjust_variant_stock", { id, expectedStockRevision: 1, onHand: 4, reason: "Counted", reserved: 0 }));
  assert.throws(() => parseMcpWriteInput("initiate_refund", { paymentAttemptId: id, amountKobo: "100", idempotencyKey: "key", reason: "approved", confirmed: true }));
});

test("operation identity uses normalized arguments and expected state", () => {
  const input = { categoryId: id.toUpperCase(), slug: "linen-top", name: "Linen top" };
  const canonical = { categoryId: id, slug: "linen-top", name: "Linen top" };
  assert.equal(mcpWriteOperationIdentity("create_product_draft", input), mcpWriteOperationIdentity("create_product_draft", canonical));
  assert.notEqual(mcpWriteOperationIdentity("create_product_draft", input), mcpWriteOperationIdentity("create_product_draft", { ...canonical, name: "Cotton top" }));
});

test("domain scope checks require both permissions for stock adjustment", () => {
  assertMcpWriteScopes(actor, "adjust_variant_stock");
  assert.throws(() => assertMcpWriteScopes({ ...actor, scopes: ["inventory:adjust"] }, "adjust_variant_stock"), { status: 403 });
  assert.throws(() => assertMcpWriteScopes({ ...actor, kind: "admin" as never }, "adjust_variant_stock"), { status: 403 });
});

test("internal adapters classify from authoritative state and return minimized committed results", async () => {
  const calls: unknown[] = [];
  const catalogue = {
    adminProduct: async () => ({ id, status: "published", revision: 4, categoryId: id, slug: "linen-top" }),
    adminProductUpdate: async (_id: string, _patch: unknown, revision: number, mcpActor: McpWriteActor) => {
      calls.push({ revision, actorKind: mcpActor.kind, actorHasOwnerId: "adminId" in mcpActor });
      return { id, status: "published", revision: 5, description: "private request text" };
    },
  };
  const adapters = new McpWriteAdapters(catalogue as never, {} as never, {} as never);
  const result = await adapters.execute("update_product_content", { id, expectedRevision: 4, patch: { description: "new content" } }, actor);
  assert.equal(result.outcome, "committed");
  assert.equal(result.risk, "sensitive");
  assert.deepEqual(result.result, { id, status: "published", revision: 5 });
  assert.deepEqual(calls, [{ revision: 4, actorKind: "mcp-integration", actorHasOwnerId: false }]);
});

test("routine catalogue copy stays routine and settings writes return only a revision", async () => {
  const catalogue = {
    adminProduct: async () => ({ id, status: "draft", revision: 2, categoryId: id, slug: "linen-top" }),
    adminProductUpdate: async () => ({ id, status: "draft", revision: 3, description: "updated" }),
  };
  const settings = { update: async () => ({ businessName: "Auray", supportEmail: "private@example.test", version: 8 }) };
  const adapters = new McpWriteAdapters(catalogue as never, {} as never, settings as never);
  const routine = await adapters.execute("update_product_content", { id, expectedRevision: 2, patch: { description: "updated" } }, actor);
  assert.equal(routine.risk, "routine");
  const settingResult = await adapters.execute("update_business_settings", {
    expectedVersion: 7, businessName: "Auray", supportEmail: "private@example.test", supportPhone: null,
    whatsappUrl: null, businessAddress: null, lowStockThreshold: 5,
  }, { ...actor, scopes: ["settings:write"] });
  assert.deepEqual(settingResult.result, { version: 8 });
});

test("category and variant risk reflects the current record and requested change", async () => {
  const catalogue = {
    adminCategory: async () => ({ id, parentId: null, isActive: true }),
    adminCategoryUpdate: async () => ({ id, revision: 2 }),
    adminVariant: async () => ({ id, productId: id, priceKobo: "1000", isActive: true }),
    adminVariantUpdate: async () => ({ id, productId: id, revision: 2 }),
  };
  const adapters = new McpWriteAdapters(catalogue as never, {} as never, {} as never);
  const categoryName = await adapters.execute("update_category", { id, expectedRevision: 1, patch: { name: "Summer" } }, actor);
  const categoryParent = await adapters.execute("update_category", { id, expectedRevision: 1, patch: { parentId: "00000000-0000-4000-8000-000000000003" } }, actor);
  const categoryActivation = await adapters.execute("update_category", { id, expectedRevision: 1, patch: { isActive: false } }, actor);
  const variantDescription = await adapters.execute("update_variant_details", { id, expectedRevision: 1, patch: { color: "Olive" } }, actor);
  const variantPrice = await adapters.execute("update_variant_details", { id, expectedRevision: 1, patch: { priceKobo: 1200 } }, actor);
  const variantActivation = await adapters.execute("update_variant_details", { id, expectedRevision: 1, patch: { isActive: false } }, actor);

  assert.equal(categoryName.risk, "routine");
  assert.equal(categoryParent.risk, "sensitive");
  assert.equal(categoryActivation.risk, "sensitive");
  assert.equal(variantDescription.risk, "routine");
  assert.equal(variantPrice.risk, "sensitive");
  assert.equal(variantActivation.risk, "sensitive");
});

test("customer correction and refund adapters remain blocked without trusted COD-494 evidence", async () => {
  const adapters = new McpWriteAdapters({} as never, {} as never, {} as never);
  const correction = await adapters.execute("correct_order_customer_association", { orderReference: "ARY-1", expectedCustomerId: null, targetCustomerId: id, reasonCode: "CUSTOMER_REQUEST" }, actor);
  assert.equal(correction.outcome, "blocked");
  assert.equal(correction.reason, "OWNER_VERIFICATION_REQUIRED");
  const refund = await adapters.execute("initiate_refund", { paymentAttemptId: id, amountKobo: "100", idempotencyKey: "safe-idempotency-123", reason: "Approved by owner" }, actor);
  assert.equal(refund.outcome, "blocked");
  assert.equal(refund.reason, "SHARED_EXECUTION_SAFEGUARDS_REQUIRED");
  assert.equal(refund.risk, "high-impact");
});
