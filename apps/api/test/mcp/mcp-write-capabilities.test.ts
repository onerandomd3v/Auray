import assert from "node:assert/strict";
import test from "node:test";
import { McpWriteAdapters } from "../../src/mcp/mcp-write-adapters.js";
import {
  assertMcpWriteScopes,
  MCP_WRITE_CAPABILITIES,
  MCP_WRITE_SCHEMAS,
  mcpWriteOperationIdentity,
  parseMcpWriteInput,
  type McpWriteActor,
} from "../../src/mcp/mcp-write-capabilities.js";
import { enabledMcpWriteCapabilities, registerMcpWriteTools } from "../../src/mcp/mcp-write-tools.js";

const id = "00000000-0000-4000-8000-000000000001";
const actor: McpWriteActor = {
  kind: "mcp-integration",
  integrationId: "00000000-0000-4000-8000-000000000002",
  clientId: "https://agent.example.test/mcp",
  requestId: "request_12345678",
  scopes: ["catalogue:write", "inventory:adjust", "inventory:read", "customers:correct", "refunds:initiate"],
};

test("all fifteen approved write capabilities have strict schemas and explicit external availability", () => {
  const names = [
    "create_product_draft", "update_product_content", "set_product_status", "create_category", "update_category",
    "create_variant", "update_variant_details", "adjust_variant_stock", "transition_fulfilment", "create_delivery_quote",
    "update_delivery_quote_status", "record_delivery_payment", "correct_order_customer_association", "initiate_refund", "update_business_settings",
  ];
  assert.deepEqual(Object.keys(MCP_WRITE_SCHEMAS), names);
  assert.deepEqual(Object.keys(MCP_WRITE_CAPABILITIES), names);
  assert.equal(Object.values(MCP_WRITE_CAPABILITIES).filter((definition) => definition.externallyExecutable).length, 14);
  assert.equal(MCP_WRITE_CAPABILITIES.initiate_refund.externallyExecutable, false);
  assert.deepEqual(MCP_WRITE_CAPABILITIES.adjust_variant_stock.requiredScopes, ["inventory:adjust", "inventory:read"]);
});

test("external write discovery requires the owner gate and excludes blocked capabilities", () => {
  const priorEnabled = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = Object.keys(MCP_WRITE_CAPABILITIES).join(",");
  try {
    assert.equal(enabledMcpWriteCapabilities().includes("initiate_refund"), false);
    assert.equal(enabledMcpWriteCapabilities().includes("correct_order_customer_association"), true);
    assert.equal(enabledMcpWriteCapabilities().length, 14);
    const names: string[] = [];
    const server = { registerTool: (name: string) => { names.push(name); } };
    registerMcpWriteTools(server as never, { ...actor, writeEnabled: false }, {} as never, (() => undefined) as never);
    assert.deepEqual(names, []);
  } finally {
    if (priorEnabled === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorEnabled;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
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

test("canonical operation identity is independent of object key insertion order", () => {
  const capability = "create_product_draft";
  const first = { categoryId: "123e4567-e89b-42d3-a456-426614174000", slug: "shirt", name: "Shirt", description: null };
  const second = { description: null, name: "Shirt", slug: "shirt", categoryId: "123e4567-e89b-42d3-a456-426614174000" };
  assert.equal(mcpWriteOperationIdentity(capability, first), mcpWriteOperationIdentity(capability, second));
});

test("domain scope checks require both permissions for stock adjustment", () => {
  assertMcpWriteScopes(actor, "adjust_variant_stock");
  assert.throws(() => assertMcpWriteScopes({ ...actor, scopes: ["inventory:adjust"] }, "adjust_variant_stock"), { status: 403 });
  assert.throws(() => assertMcpWriteScopes({ ...actor, kind: "admin" as never }, "adjust_variant_stock"), { status: 403 });
});

test("stock proposal state captures on-hand, reserved, available and revision", async () => {
  const catalogue = {
    adminVariantStock: async (variantId: string) => {
      assert.equal(variantId, id);
      return { onHand: 8, reserved: 3, available: 5, revision: 6 };
    },
  };
  const adapters = new McpWriteAdapters(catalogue as never, {} as never, {} as never, {} as never);
  const state = await adapters.proposalState("adjust_variant_stock", { id, expectedStockRevision: 6, onHand: 10, reason: "Counted" });
  assert.deepEqual(state, { onHand: 8, reserved: 3, available: 5, revision: 6 });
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
  const adapters = new McpWriteAdapters(catalogue as never, {} as never, {} as never, {} as never);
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
  const adapters = new McpWriteAdapters(catalogue as never, {} as never, settings as never, {} as never);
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
    adminCategory: async () => ({ id, parentId: null, isActive: true, revision: 1 }),
    adminCategoryUpdate: async () => ({ id, revision: 2 }),
    adminVariant: async () => ({ id, productId: id, priceKobo: "1000", isActive: true, revision: 1 }),
    adminVariantUpdate: async () => ({ id, productId: id, revision: 2 }),
  };
  const adapters = new McpWriteAdapters(catalogue as never, {} as never, {} as never, {} as never);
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

test("all service-backed write adapters use domain services and return safe committed projections", async () => {
  const calls: string[] = [];
  const catalogue = {
    adminProductCreate: async () => { calls.push("create_product_draft"); return { id, status: "draft", revision: 1, description: "private copy" }; },
    adminProduct: async () => ({ id, status: "draft", categoryId: id, slug: "linen-top", revision: 1 }),
    adminProductUpdate: async () => { calls.push("update_product_content"); return { id, status: "draft", revision: 2, description: "private copy" }; },
    adminProductStatus: async () => { calls.push("set_product_status"); return { id, status: "archived", revision: 2, description: "private copy" }; },
    adminCategoryCreate: async () => { calls.push("create_category"); return { id, revision: 1, description: "private copy" }; },
    adminCategory: async () => ({ id, parentId: null, isActive: true, revision: 1 }),
    adminCategoryUpdate: async () => { calls.push("update_category"); return { id, revision: 2, description: "private copy" }; },
    adminVariantCreate: async () => { calls.push("create_variant"); return { id, productId: id, revision: 1, priceKobo: "1000" }; },
    adminVariant: async () => ({ id, productId: id, priceKobo: "1000", isActive: true, revision: 1 }),
    adminVariantUpdate: async () => { calls.push("update_variant_details"); return { id, productId: id, revision: 2, priceKobo: "1200", isActive: true, onHand: 5 }; },
    adjustVariantStock: async () => { calls.push("adjust_variant_stock"); return { id, before: 5, onHand: 4, reserved: 1, available: 3, revision: 2 }; },
  };
  const fulfilment = {
    transition: async () => { calls.push("transition_fulfilment"); return { orderReference: "ARY-1", fulfilmentStatus: "processing", version: "2026-01-01T00:00:00.000000Z", unchanged: false }; },
    createQuote: async () => { calls.push("create_delivery_quote"); return { id, orderId: id, amountKobo: "1000", currency: "NGN", status: "quoted", notes: "private note" }; },
    updateQuote: async () => { calls.push("update_delivery_quote_status"); return { id, status: "accepted", notes: "private note" }; },
    recordDeliveryPayment: async () => { calls.push("record_delivery_payment"); return { id, quoteId: id, status: "paid", unchanged: false, notes: "private note" }; },
  };
  const settings = { update: async () => { calls.push("update_business_settings"); return { version: 2, supportEmail: "private@example.test" }; } };
  const adapters = new McpWriteAdapters(catalogue as never, fulfilment as never, settings as never, {} as never);
  const fullActor = { ...actor, scopes: [...actor.scopes, "fulfilment:write" as const, "delivery:write" as const, "settings:write" as const] };
  const expectedVersion = "2026-01-01T00:00:00.000000Z";
  const inputs: Array<[Parameters<typeof adapters.execute>[0], unknown]> = [
    ["create_product_draft", { categoryId: id, slug: "linen-top", name: "Linen top" }],
    ["update_product_content", { id, expectedRevision: 1, patch: { name: "Linen top" } }],
    ["set_product_status", { id, expectedRevision: 1, expectedStatus: "draft", status: "archived" }],
    ["create_category", { name: "Summer", slug: "summer" }],
    ["update_category", { id, expectedRevision: 1, patch: { name: "Summer" } }],
    ["create_variant", { productId: id, expectedProductRevision: 1, sku: "LINEN-M", size: "M", color: "Olive", priceKobo: 1000 }],
    ["update_variant_details", { id, expectedRevision: 1, patch: { color: "Olive" } }],
    ["adjust_variant_stock", { id, expectedStockRevision: 1, onHand: 4, reason: "Counted stock" }],
    ["transition_fulfilment", { orderReference: "ARY-1", expectedVersion, status: "processing" }],
    ["create_delivery_quote", { orderReference: "ARY-1", expectedVersion, expectedCurrentQuote: null, expectedCurrentPayment: null, amountKobo: 1000 }],
    ["update_delivery_quote_status", { orderReference: "ARY-1", quoteId: id, expectedVersion, expectedCurrentQuote: { id, status: "quoted" }, expectedCurrentPayment: null, expectedStatus: "quoted", status: "accepted" }],
    ["record_delivery_payment", { orderReference: "ARY-1", expectedVersion, expectedCurrentQuote: { id, status: "accepted" }, expectedCurrentPayment: null, quoteId: id, status: "paid" }],
    ["update_business_settings", { expectedVersion: 1, businessName: "Auray", supportEmail: null, supportPhone: null, whatsappUrl: null, businessAddress: null, lowStockThreshold: 5 }],
  ];
  const results = [];
  for (const [capability, input] of inputs) results.push(await adapters.execute(capability, input, fullActor));
  assert.deepEqual(calls, inputs.map(([capability]) => capability));
  assert.ok(results.every((result) => result.outcome === "committed"));
  assert.deepEqual(results.map((result) => result.result), [
    { id, status: "draft", revision: 1 },
    { id, status: "draft", revision: 2 },
    { id, status: "archived", revision: 2, unchanged: false },
    { id, revision: 1 },
    { id, revision: 2 },
    { id, productId: id, revision: 1 },
    { id, productId: id, priceKobo: "1200", isActive: true, revision: 2 },
    { id, before: 5, onHand: 4, reserved: 1, available: 3, revision: 2 },
    { orderReference: "ARY-1", fulfilmentStatus: "processing", version: expectedVersion, unchanged: false },
    { id, orderId: id, amountKobo: "1000", currency: "NGN", status: "quoted" },
    { id, status: "accepted" },
    { id, quoteId: id, status: "paid", unchanged: false },
    { version: 2 },
  ]);
});

test("customer correction executes through its domain service with persisted owner approval evidence", async () => {
  let correctionInput: unknown;
  const customerCorrection = { correctAssociation: async (input: unknown) => {
    correctionInput = input;
    return { orderReference: "ARY-1", customerId: id };
  } };
  const adapters = new McpWriteAdapters({} as never, {} as never, {} as never, customerCorrection as never);
  const trustedOwnerApproval = { approvalId: id, actionId: id, ownerAdminId: 1, approvedAt: "2026-01-01T00:00:00.000Z", verifiedAt: "2026-01-01T00:00:00.000Z", operationIdentity: "a".repeat(64) };
  const correction = await adapters.execute("correct_order_customer_association", { orderReference: "ARY-1", expectedCustomerId: null, targetCustomerId: id, reasonCode: "CUSTOMER_REQUEST" }, { ...actor, operationIdentity: trustedOwnerApproval.operationIdentity, trustedOwnerApproval });
  assert.equal(correction.outcome, "committed");
  assert.deepEqual(correction.result, { orderReference: "ARY-1", customerId: id });
  assert.equal((correctionInput as { mcpActor: McpWriteActor }).mcpActor.trustedOwnerApproval?.ownerAdminId, 1);
  assert.equal((correctionInput as { actorAdminId?: number }).actorAdminId, undefined);
});

test("refund adapter remains blocked while high-impact policy is unresolved", async () => {
  const adapters = new McpWriteAdapters({} as never, {} as never, {} as never, {} as never);
  const refund = await adapters.execute("initiate_refund", { paymentAttemptId: id, amountKobo: "100", idempotencyKey: "safe-idempotency-123", reason: "Approved by owner" }, actor);
  assert.equal(refund.outcome, "blocked");
  assert.equal(refund.reason, "SHARED_EXECUTION_SAFEGUARDS_REQUIRED");
  assert.equal(refund.risk, "high-impact");
});
