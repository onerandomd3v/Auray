import assert from "node:assert/strict";
import test from "node:test";
import { McpAnalyticsReadService, McpCatalogueReadService, McpOrderReadService, McpCustomerReadService, McpRefundSettingsReadService, type McpReadActor } from "../../src/mcp/mcp-read-services.js";
import { registerMcpDomainTools } from "../../src/mcp/mcp-domain-tools.js";

const actor = (scopes: McpReadActor["scopes"]): McpReadActor => ({ clientId: "client", integrationId: "integration", scopes, requestId: "correlation-123" });

test("order search disables customer matching and removes customer and delivery fields without their scopes", async () => {
  let customerSearch: boolean | undefined;
  const service = new McpOrderReadService({
    list: async (_query: unknown, allowed: boolean) => { customerSearch = allowed; return { total: 1, data: [{ orderReference: "ARY-1", productTotalKobo: 100, customer: { name: "Private Name", email: "private@example.test" }, deliveryPaymentStatus: "paid" }] }; },
  } as never, {} as never, { readsEnabled: () => true } as never);
  const result = await service.searchOrders(actor(["orders:read"]), { q: "ARY-1", page: 1, pageSize: 10 });
  assert.equal(customerSearch, false);
  assert.deepEqual(result.data[0], {
    orderReference: "ARY-1", productTotalKobo: 100,
    customerDetails: { state: "not_authorized" }, deliveryDetails: { state: "not_authorized" },
  });
});

test("fulfilment queue asks the business service not to load restricted sections", async () => {
  let options: unknown;
  const service = new McpOrderReadService({ fulfilmentQueue: async (_query: unknown, value: unknown) => { options = value; return { total: 0, counts: {}, data: [] }; } } as never, {} as never, { readsEnabled: () => true } as never);
  const result = await service.listFulfilmentQueue(actor(["fulfilment:read"]), {});
  assert.deepEqual(options, { includeCustomer: false, includeDelivery: false });
  assert.deepEqual(result, { total: 0, counts: {}, data: [] });
});

test("fulfilment-only reads include a separate allowlisted history without loading delivery data", async () => {
  let fulfilmentHistoryCalls = 0;
  let deliveryHistoryCalls = 0;
  const service = new McpOrderReadService({} as never, {
    read: async () => ({ orderReference: "ARY-1", orderStatus: "confirmed", fulfilmentStatus: "processing", version: "v1", latestDeliveryQuote: null, latestDeliveryPayment: null }),
    fulfilmentHistoryPage: async () => { fulfilmentHistoryCalls += 1; return { data: [{ at: "2026-12-01T12:30:45.000000Z", action: "order.fulfilment.processing", entityType: "order", details: { private: true } }], nextCursor: "next-fulfilment" }; },
    deliveryHistoryPage: async () => { deliveryHistoryCalls += 1; return { data: [{ at: "2026-12-01T12:30:45.000000Z", action: "delivery.payment.recorded", entityType: "delivery_payment_event", details: { private: true } }], nextCursor: "next-delivery" }; },
  } as never, { readsEnabled: () => true } as never);
  const result = await service.getFulfilment(actor(["fulfilment:read"]), { orderReference: "ARY-1" });
  assert.deepEqual(result.history, { data: [{ occurredAt: "2026-12-01T12:30:45.000000Z", action: "order.fulfilment.processing", entityType: "order" }], nextCursor: "next-fulfilment" });
  assert.deepEqual(result.deliveryDetails, { state: "not_authorized" });
  assert.equal(fulfilmentHistoryCalls, 1);
  assert.equal(deliveryHistoryCalls, 0);
});

test("delivery history uses its own cursor and does not replace the fulfilment event page", async () => {
  const options: Array<[number, string | undefined]> = [];
  const service = new McpOrderReadService({} as never, {
    read: async () => ({ orderReference: "ARY-1", orderStatus: "confirmed", fulfilmentStatus: "processing", version: "v1", latestDeliveryQuote: { id: "quote", amountKobo: "10", currency: "NGN", status: "accepted" }, latestDeliveryPayment: { id: "event", status: "paid", quoteId: "quote", recordedAt: "2026-12-01T12:30:45.000000Z" } }),
    fulfilmentHistoryPage: async (_reference: string, limit: number, cursor?: string) => { options.push([limit, cursor]); return { data: [{ at: "2026-12-01T12:30:45.000000Z", action: "order.fulfilment.processing", entityType: "order" }], nextCursor: "next-fulfilment" }; },
    deliveryHistoryPage: async (_reference: string, limit: number, cursor?: string) => { options.push([limit, cursor]); return { data: [{ at: "2026-12-02T12:30:45.000000Z", action: "delivery.payment.recorded", entityType: "delivery_payment_event", details: { secret: true } }], nextCursor: "next-delivery" }; },
  } as never, { readsEnabled: () => true } as never);
  const result = await service.getFulfilment(actor(["fulfilment:read", "delivery:read"]), { orderReference: "ARY-1", historyCursor: "fulfilment-cursor", deliveryHistoryCursor: "delivery-cursor" });
  assert.equal(result.history.data[0]?.action, "order.fulfilment.processing");
  assert.equal(result.deliveryDetails.history.data[0]?.action, "delivery.payment.recorded");
  assert.equal(result.deliveryDetails.history.data[0]?.occurredAt, "2026-12-02T12:30:45.000000Z");
  assert.equal("details" in result.deliveryDetails.history.data[0]!, false);
  assert.deepEqual(options, [[25, "fulfilment-cursor"], [25, "delivery-cursor"]]);
});

test("catalogue pagination normalizes equivalent UUID casing and accepts its generated variant cursor", async () => {
  const upperId = "123E4567-E89B-42D3-A456-426614174000";
  const lowerId = upperId.toLowerCase();
  let continuation = false;
  const catalogue = {
    adminVariantsPage: async (productId: string, _limit: number, cursor?: string) => {
      assert.equal(productId, lowerId);
      if (!cursor) return { data: [{ sku: "A" }], nextCursor: Buffer.from(JSON.stringify({ productId, sku: "A" + "\u0001".repeat(98) + "X" })).toString("base64url") };
      assert.equal(cursor.length > 512, true);
      assert.equal(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")).productId, productId);
      continuation = true;
      return { data: [{ sku: "B" }], nextCursor: null };
    },
  };
  const service = new McpCatalogueReadService(catalogue as never, {} as never);
  const first = await service.listVariants(actor(["catalogue:read"]), { productId: upperId, limit: 1 });
  assert.ok(first.nextCursor);
  const second = await service.listVariants(actor(["catalogue:read"]), { productId: lowerId, limit: 1, cursor: first.nextCursor });
  assert.equal(second.data[0]?.sku, "B");
  assert.equal(continuation, true);
});

test("product, subcategory and media pagination calls use normalized UUIDs", async () => {
  const upperId = "ABCDEF12-3456-4789-ABCD-1234567890AB";
  const normalized = upperId.toLowerCase();
  const seen: string[] = [];
  const catalogue = {
    adminProduct: async (id: string) => { seen.push(`product:${id}`); return { id }; },
    adminVariantsPage: async (id: string) => { seen.push(`variants:${id}`); return { data: [], nextCursor: null }; },
    adminSubcategoriesPage: async (id: string) => { seen.push(`subcategory:${id}`); return { data: [], nextCursor: null }; },
  };
  const media = { listPublicMetadata: async (id: string) => { seen.push(`media:${id}`); return { data: [], nextCursor: null }; } };
  const service = new McpCatalogueReadService(catalogue as never, media as never);
  await service.getProduct(actor(["catalogue:read"]), upperId, {});
  await service.listSubcategories(actor(["catalogue:read"]), { categoryId: upperId });
  await service.listProductImageMetadata(actor(["catalogue:read"]), { productId: upperId });
  assert.deepEqual(seen, [`product:${normalized}`, `variants:${normalized}`, `subcategory:${normalized}`, `media:${normalized}`]);
});

test("customer projection omits direct identifiers and financial metrics without both customer scopes", async () => {
  const service = new McpCustomerReadService({
    readsEnabled: () => true,
    list: async () => ({ total: 1, page: 1, pageSize: 10, data: [{ id: "customer-id", displayName: "Buyer", email: "private@example.test", phone: "+2348000000000", whatsappNumber: null, orderCount: 2, paidOrderCount: 1, returningCustomer: false, netProductSpendKobo: "5000" }] }),
  } as never);
  const result = await service.search(actor(["customers:read"]), { page: 1, pageSize: 10 });
  assert.deepEqual(result.data[0], {
    id: "customer-id", displayName: "Buyer", orderCount: 2,
    financialHistory: { state: "not_authorized" },
  });
});

test("customer reads report feature-gate unavailability instead of an empty success", async () => {
  const service = new McpCustomerReadService({ readsEnabled: () => false, list: async () => assert.fail("must not query gated data") } as never);
  assert.deepEqual(await service.search(actor(["customers:read"]), {}), { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" });
});

test("customer order payment evidence is withheld without financial scope", async () => {
  const service = new McpCustomerReadService({
    readsEnabled: () => true,
    detail: async () => ({ id: "customer-id", displayName: "Buyer", email: "private@example.test", phone: "private", whatsappNumber: null, orderCount: 1, paidOrderCount: 1, returningCustomer: false, netProductSpendKobo: "5000", orderHistory: { total: 1, page: 1, pageSize: 10 }, orders: [{ orderReference: "ARY-1", productTotalKobo: "5000", netProductSpendKobo: "5000", successfullyPaid: true, productPaymentStatus: "paid", customerEmail: "private@example.test" }] }),
  } as never);
  const result = await service.get(actor(["customers:read"]), "123e4567-e89b-42d3-a456-426614174000", {});
  assert.deepEqual(result.financialHistory, { state: "not_authorized" });
  assert.deepEqual(result.orders[0], { orderReference: "ARY-1", financialHistory: { state: "not_authorized" } });
  const authorized = await service.get(actor(["customers:read", "customers:financial:read"]), "123e4567-e89b-42d3-a456-426614174000", {});
  assert.deepEqual(authorized.orders[0]?.financial, { productTotalKobo: "5000", netProductSpendKobo: "5000", successfullyPaid: true, productPaymentStatus: "paid" });
});

test("recent-order names require customers scope and the customer-read gate", async () => {
  const passed: boolean[] = [];
  const analytics = { getRecentOrders: async (_limit: number, _asOf: Date, includeName: boolean) => { passed.push(includeName); return { asOf: "2026-01-01T00:00:00.000Z", data: [{ orderReference: "ARY-1", customerName: includeName ? "Snapshot name" : "Customer details withheld" }] }; } };
  const service = new McpAnalyticsReadService(analytics as never, {} as never, { readsEnabled: () => true } as never);
  const withheld = await service.recentOrders(actor(["orders:read"]), 5, new Date());
  assert.deepEqual(withheld.data[0], { orderReference: "ARY-1", customerDetails: { state: "not_authorized" } });
  const allowed = await service.recentOrders(actor(["orders:read", "customers:read"]), 5, new Date());
  assert.deepEqual(allowed.data[0], { orderReference: "ARY-1", customer: { displayName: "Snapshot name" } });
  assert.deepEqual(passed, [false, true]);
});

test("refund detail projection excludes provider identifiers and payment evidence", async () => {
  const service = new McpRefundSettingsReadService({ get: async () => ({ id: "refund-id", amountKobo: "1000", currency: "NGN", status: "pending", requestedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", canRetry: false, providerReference: "private", providerRefundId: "private-refund", providerAmountPaid: "secret", rawEvidence: { token: "secret" } }) } as never, {} as never);
  const result = await service.getRefund(actor(["refunds:read"]), "123e4567-e89b-42d3-a456-426614174000");
  assert.deepEqual(result, { id: "refund-id", amountKobo: "1000", currency: "NGN", status: "pending", requestedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", canRetry: false });
});

test("domain tool discovery follows scopes and rejects unknown schema properties", () => {
  const registered = new Map<string, { inputSchema: { safeParse(value: unknown): { success: boolean } } }>();
  const server = { registerTool: (name: string, config: { inputSchema: { safeParse(value: unknown): { success: boolean } } }) => registered.set(name, config) } as never;
  registerMcpDomainTools(server, actor(["catalogue:read"]), {} as never, {} as never, {} as never, {} as never, async () => undefined);
  assert.equal(registered.has("list_products"), true);
  assert.equal(registered.has("get_product"), true);
  assert.equal(registered.has("search_orders"), false);
  assert.equal(registered.has("get_business_settings"), false);
  assert.equal(registered.get("list_products")?.inputSchema.safeParse({ limit: 10 }).success, true);
  assert.equal(registered.get("list_products")?.inputSchema.safeParse({ limit: 10, sql: "select 1" }).success, false);
});

test("action status is separately scoped, integration-bound, and has no execution side effects", async () => {
  const registered = new Map<string, { handler: (args: unknown) => Promise<unknown>; inputSchema: { safeParse(value: unknown): { success: boolean } } }>();
  const server = { registerTool: (name: string, config: { inputSchema: { safeParse(value: unknown): { success: boolean } } }, handler: (args: unknown) => Promise<unknown>) => registered.set(name, { inputSchema: config.inputSchema, handler }) } as never;
  const statusCalls: unknown[][] = [];
  const auditCalls: string[] = [];
  registerMcpDomainTools(server, actor(["actions:status"]), {} as never, {} as never, {} as never, {} as never,
    async (name) => { auditCalls.push(name); },
    async (...args) => {
      statusCalls.push(args);
      return { id: String(args[0]), capability: "adjust_variant_stock", status: "committed", risk: "sensitive", outcome: "committed", safeResult: { available: 4 }, safeFailureCode: null, expiresAt: new Date(0), createdAt: new Date(0), updatedAt: new Date(0), requiredScopes: ["inventory:read", "inventory:adjust"] };
    });
  const tool = registered.get("get_action_status");
  assert.ok(tool);
  const id = "123e4567-e89b-42d3-a456-426614174000";
  assert.equal(tool.inputSchema.safeParse({ actionId: id, execute: true }).success, false);
  const result = await tool.handler({ actionId: id }) as { structuredContent: { safeResult: unknown } };
  assert.deepEqual(result.structuredContent.safeResult, null);
  assert.deepEqual(statusCalls, [[id, "integration", "client"]]);
  assert.deepEqual(auditCalls, ["get_action_status"]);
});

test("pending action status preserves a missing safe result for a fully scoped integration", async () => {
  const registered = new Map<string, { handler: (args: unknown) => Promise<unknown> }>();
  const server = { registerTool: (name: string, _config: unknown, handler: (args: unknown) => Promise<unknown>) => registered.set(name, { handler }) } as never;
  registerMcpDomainTools(server, actor(["actions:status", "inventory:read", "inventory:adjust"]), {} as never, {} as never, {} as never, {} as never,
    async () => undefined,
    async (id) => ({ id, capability: "adjust_variant_stock", status: "pending", risk: "sensitive", outcome: null, safeResult: null, safeFailureCode: null, expiresAt: new Date(), createdAt: new Date(), updatedAt: new Date(), requiredScopes: ["inventory:read", "inventory:adjust"] }));
  const response = await registered.get("get_action_status")?.handler({ actionId: "123e4567-e89b-42d3-a456-426614174000" }) as { structuredContent: { safeResult: unknown } };
  assert.equal(response.structuredContent.safeResult, null);
});

test("variant cursor schemas accept cursors emitted by maximum-length escaped SKUs", () => {
  const registered = new Map<string, { inputSchema: { safeParse(value: unknown): { success: boolean } } }>();
  const server = { registerTool: (name: string, config: { inputSchema: { safeParse(value: unknown): { success: boolean } } }) => registered.set(name, config) } as never;
  registerMcpDomainTools(server, actor(["catalogue:read"]), {} as never, {} as never, {} as never, {} as never, async () => undefined);
  const productId = "123e4567-e89b-42d3-a456-426614174000";
  const sku = `A${"\u0001".repeat(98)}X`;
  const cursor = Buffer.from(JSON.stringify({ productId, sku })).toString("base64url");
  assert.ok(cursor.length > 512);
  assert.equal(registered.get("list_variants")?.inputSchema.safeParse({ productId, cursor, limit: 1 }).success, true);
  assert.equal(registered.get("get_product")?.inputSchema.safeParse({ id: productId, cursor, limit: 1 }).success, true);
});

test("domain tool audit rejection fails closed and does not expose persistence details", async () => {
  const registered = new Map<string, { handler: (args: unknown) => Promise<unknown> }>();
  const server = { registerTool: (name: string, _config: unknown, handler: (args: unknown) => Promise<unknown>) => registered.set(name, { handler }) } as never;
  const settings = { getBusinessSettings: async () => ({ businessName: "Auray" }) };
  registerMcpDomainTools(server, actor(["settings:read"]), {} as never, {} as never, {} as never, settings as never, async () => { throw new Error("private database role and table name"); });
  const response = await registered.get("get_business_settings")?.handler({}) as { isError?: boolean; content: Array<{ text: string }>; structuredContent: { error?: { code?: string } } };
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent.error?.code, "TEMPORARY_UNAVAILABLE");
  assert.doesNotMatch(response.content[0]?.text ?? "", /private database role and table name/);
});

test("domain tools measure the complete serialized result envelope", async () => {
  const registered = new Map<string, { handler: (args: unknown) => Promise<unknown> }>();
  const server = { registerTool: (name: string, _config: unknown, handler: (args: unknown) => Promise<unknown>) => registered.set(name, { handler }) } as never;
  const payload = { data: [{ description: "\n".repeat(105_000) }] };
  assert.ok(Buffer.byteLength(JSON.stringify(payload), "utf8") < 512_000);
  const catalogue = { listProducts: async () => payload };
  const outcomes: string[] = [];
  registerMcpDomainTools(server, actor(["catalogue:read"]), catalogue as never, {} as never, {} as never, {} as never, async (_name, _actor, outcome) => { outcomes.push(outcome); });
  const response = await registered.get("list_products")?.handler({}) as { isError?: boolean; structuredContent: { error?: { code?: string } } };
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent.error?.code, "OUTPUT_TOO_LARGE");
  assert.deepEqual(outcomes, ["failed"]);
});

test("the read registry exposes exactly the approved 20 domain capabilities when scopes are granted", () => {
  const registered = new Map<string, unknown>();
  const server = { registerTool: (name: string) => registered.set(name, true) } as never;
  const allReadScopes = ["analytics:read", "analytics:customers:read", "catalogue:read", "inventory:read", "orders:read", "fulfilment:read", "delivery:read", "customers:read", "customers:financial:read", "refunds:read", "settings:read"] as const;
  registerMcpDomainTools(server, actor(allReadScopes), {} as never, {} as never, {} as never, {} as never, async () => undefined);
  assert.equal(registered.size, 20);
  for (const name of ["create_product_draft", "update_product_content", "set_product_status", "create_category", "update_category", "create_variant", "update_variant_details", "adjust_variant_stock", "transition_fulfilment", "create_delivery_quote", "update_delivery_quote_status", "record_delivery_payment", "correct_order_customer_association", "initiate_refund", "update_business_settings"]) assert.equal(registered.has(name), false, name);
  for (const name of ["list_products", "get_product", "list_categories", "list_subcategories", "get_category", "list_variants", "get_variant", "list_product_image_metadata", "search_orders", "get_order", "list_fulfilment_queue", "get_fulfilment", "list_delivery_quotes", "search_customers", "get_customer", "find_customer_correction_targets", "list_refund_review_items", "get_refund_review_history", "get_refund", "get_business_settings"]) assert.equal(registered.has(name), true, name);
});
