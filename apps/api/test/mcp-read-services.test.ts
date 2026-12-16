import assert from "node:assert/strict";
import test from "node:test";
import { McpAnalyticsReadService, McpOrderReadService, McpCustomerReadService, McpRefundSettingsReadService, type McpReadActor } from "../src/mcp/mcp-read-services.js";
import { registerMcpDomainTools } from "../src/mcp/mcp-domain-tools.js";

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

test("fulfilment history preserves event timestamps in its allowlisted projection", async () => {
  const service = new McpOrderReadService({} as never, {
    read: async () => ({ orderReference: "ARY-1", orderStatus: "confirmed", fulfilmentStatus: "processing", version: "v1", latestDeliveryQuote: null, latestDeliveryPayment: null }),
    historyPage: async () => ({ data: [{ at: "2026-12-01T12:30:45.000000Z", action: "order.fulfilment.processing", entityType: "order", details: { private: true } }], nextCursor: null }),
  } as never, { readsEnabled: () => true } as never);
  const result = await service.getFulfilment(actor(["fulfilment:read", "delivery:read"]), { orderReference: "ARY-1" });
  assert.deepEqual(result.deliveryDetails.history.data, [{ occurredAt: "2026-12-01T12:30:45.000000Z", action: "order.fulfilment.processing", entityType: "order" }]);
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

test("the read registry exposes exactly the approved 20 domain capabilities when scopes are granted", () => {
  const registered = new Map<string, unknown>();
  const server = { registerTool: (name: string) => registered.set(name, true) } as never;
  const allReadScopes = ["analytics:read", "analytics:customers:read", "catalogue:read", "inventory:read", "orders:read", "fulfilment:read", "delivery:read", "customers:read", "customers:financial:read", "refunds:read", "settings:read"] as const;
  registerMcpDomainTools(server, actor(allReadScopes), {} as never, {} as never, {} as never, {} as never, async () => undefined);
  assert.equal(registered.size, 20);
  for (const name of ["list_products", "get_product", "list_categories", "list_subcategories", "get_category", "list_variants", "get_variant", "list_product_image_metadata", "search_orders", "get_order", "list_fulfilment_queue", "get_fulfilment", "list_delivery_quotes", "search_customers", "get_customer", "find_customer_correction_targets", "list_refund_review_items", "get_refund_review_history", "get_refund", "get_business_settings"]) assert.equal(registered.has(name), true, name);
});
