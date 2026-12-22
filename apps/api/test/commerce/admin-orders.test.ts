import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { Module, UnauthorizedException } from "@nestjs/common";
import { AdminOrdersController } from "../../src/commerce/admin-orders.controller.js";
import { AdminOrdersService } from "../../src/commerce/admin-orders.service.js";
import { AdminAuthService } from "../../src/admin-auth/admin-auth.service.js";
import { AdminBffGuard } from "../../src/admin-auth/admin-bff.guard.js";
import { createApiApplication } from "../../src/main.js";
import type { Pool } from "pg";

const baseRow = {
  id: "00000000-0000-4000-8000-000000000001", orderReference: "ARY-2026-00001", createdAt: new Date("2026-11-19T12:00:00.000Z"),
  orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "not_quoted",
  productTotalKobo: "125000", customerName: "Ada Buyer", customerEmail: "ada@example.test", customerPhone: "+2348012345678",
  deliveryAddress: { line1: "1 Example Road", line2: null, city: "Lagos", state: "Lagos", postalCode: null, country: "NG" },
  acceptedPolicyVersionId: "00000000-0000-4000-8000-000000000002",
  items: [{ productName: "Linen set", sku: "LINEN-S", size: "S", color: "Wine", quantity: 1, unitPriceKobo: "125000", lineTotalKobo: "125000" }],
};

test("order query parser enforces pagination, bounded search and known filters", async () => {
  const { parseQuery } = await import("../../src/commerce/admin-orders.controller.js");
  assert.deepEqual(parseQuery({ page: "2", pageSize: "25", q: " ARY ", orderStatus: "confirmed", productPaymentStatus: "paid" }), {
    page: 2, pageSize: 25, q: "ARY", orderStatus: "confirmed", productPaymentStatus: "paid",
  });
  for (const query of [{ page: "0" }, { pageSize: "101" }, { q: "x".repeat(121) }, { orderStatus: "paid" }, { extra: "x" }])
    assert.throws(() => parseQuery(query), (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 400);
});

test("fulfilment query parser accepts only lifecycle states and bounded pages", async () => {
  const { parseFulfilmentQuery } = await import("../../src/commerce/admin-orders.controller.js");
  assert.deepEqual(parseFulfilmentQuery({ status: "processing", page: "2", pageSize: "20" }), { status: "processing", page: 2, pageSize: 20 });
  assert.deepEqual(parseFulfilmentQuery({}), { status: "unfulfilled", page: 1, pageSize: 20 });
  for (const query of [{ status: "on_hold" }, { pageSize: "101" }, { extra: "yes" }])
    assert.throws(() => parseFulfilmentQuery(query), (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 400);
});

test("fulfilment queue uses paid eligibility, stage-consistent counts and deterministic pagination", async () => {
  let sql = ""; let values: unknown[] = [];
  const pool = { async query(text: string, params: unknown[]) { sql = text; values = params; return { rows: [{ counts: { unfulfilled: 1, processing: 0, dispatched: 0, delivered: 0, returned: 0 }, total: "1", data: [{
    orderReference: baseRow.orderReference, createdAt: "2026-11-19T12:00:00.123456Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "paid", productTotalKobo: "125000",
    customer: { name: "Ada Buyer", email: "ada@example.test", whatsapp: "+2348012345678" }, itemCount: 3, locality: "Lagos, Lagos, NG",
  }] }] }; } } as unknown as Pool;
  const result = await new AdminOrdersService(pool).fulfilmentQueue({ status: "unfulfilled", page: 2, pageSize: 5 });
  assert.deepEqual(values, ["unfulfilled", 5, 5, true, true]);
  assert.match(sql, /ps\.status='paid'/);
  assert.match(sql, /ps\.status in \('paid','partially_refunded','refund_pending','refunded'\)/);
  assert.match(sql, /order by created_at desc,id desc limit \$2 offset \$3/);
  assert.match(sql, /jsonb_agg\(payload order by created_at desc,id desc\)/);
  assert.match(sql, /rr\.status in \('requested','pending','ambiguous','succeeded'\)/);
  assert.equal(result.total, 1);
  assert.equal(result.data[0]?.itemCount, 3);
  assert.equal(result.counts.unfulfilled, 1);
  assert.equal(result.data[0]?.customer.whatsapp, "+2348012345678");
  assert.equal(result.data[0]?.createdAt, "2026-11-19T12:00:00.123Z");
  assert.equal(result.data[0]?.deliveryPaymentStatus, "paid");
});

test("fulfilment queue can omit gated customer and delivery lookups for integrations", async () => {
  let sql = ""; let values: unknown[] = [];
  const pool = { async query(text: string, params: unknown[]) { sql = text; values = params; return { rows: [{ counts: { unfulfilled: 1, processing: 0, dispatched: 0, delivered: 0, returned: 0 }, total: "1", data: [{
    orderReference: "ARY-2026-00001", createdAt: "2026-11-19T12:00:00.123456Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: null, productTotalKobo: "125000", customer: null, itemCount: 3, locality: null,
  }] }] }; } } as unknown as Pool;
  const result = await new AdminOrdersService(pool).fulfilmentQueue({ status: "unfulfilled", page: 1, pageSize: 10 }, { includeCustomer: false, includeDelivery: false });
  assert.deepEqual(values, ["unfulfilled", 10, 0, false, false]);
  assert.match(sql, /where \$4::boolean/);
  assert.match(sql, /case when \$5::boolean then jsonb_build_object/);
  assert.equal(result.data[0]?.deliveryPaymentStatus, null);
  assert.equal(result.data[0]?.customer, null);
  assert.equal(result.data[0]?.locality, null);
});

test("order list uses bound filters and offsets, and returns a minimized owner summary", async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const pool = { async query(text: string, values: unknown[]) {
    calls.push({ text, values });
    return calls.length === 1 ? { rows: [{ total: "1" }] } : { rows: [baseRow] };
  } } as unknown as Pool;
  const service = new AdminOrdersService(pool);
  const result = await service.list({ q: "ARY_%", orderStatus: "confirmed", productPaymentStatus: "paid", page: 3, pageSize: 10 });
  assert.deepEqual(calls[0]?.values, ["ARY_%", true, "confirmed", "paid"]);
  assert.deepEqual(calls[1]?.values, ["ARY_%", true, "confirmed", "paid", 10, 20]);
  assert.match(calls[1]?.text ?? "", /limit \$5 offset \$6/);
  assert.equal(result.total, 1);
  assert.deepEqual(result.data[0], {
    orderReference: "ARY-2026-00001", createdAt: "2026-11-19T12:00:00.000Z", orderStatus: "confirmed",
    productPaymentStatus: "paid", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "not_quoted",
    productTotalKobo: 125000, customer: { name: "Ada Buyer", email: "ada@example.test", whatsapp: null },
  });
  assert.equal(JSON.stringify(result).includes("+2348012345678"), false);
  assert.equal(JSON.stringify(result).includes("providerReference"), false);
});

test("order list can exclude customer matching while preserving the order-reference search", async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const pool = { async query(text: string, values: unknown[]) {
    calls.push({ text, values });
    return calls.length === 1 ? { rows: [{ total: "0" }] } : { rows: [] };
  } } as unknown as Pool;
  await new AdminOrdersService(pool).list({ q: "ARY-", page: 1, pageSize: 10 }, false);
  assert.deepEqual(calls[0]?.values, ["ARY-", false]);
  assert.match(calls[0]?.text ?? "", /position\(lower\(\$1\) in lower\(o\.order_reference\)\)/);
  assert.match(calls[0]?.text ?? "", /\$2::boolean and \(position\(lower\(\$1\) in lower\(o\.customer_name\)\)/);
});

test("order detail returns snapshots and a safe audit summary, and hides provider data", async () => {
  let calls = 0;
  const pool = { async query(...args: unknown[]) {
    void args[0];
    calls += 1;
    return calls === 1 ? { rows: [baseRow] } : { rows: [
      { id: "audit-1", at: new Date("2026-11-19T12:00:00.000Z"), action: "orders.guest_created", nextStatus: null },
      { id: "payment-1", at: new Date("2026-11-19T12:01:00.000Z"), action: "payment.status_changed", nextStatus: "succeeded" },
    ] };
  } } as unknown as Pool;
  const order = await new AdminOrdersService(pool).get("ARY-2026-00001");
  assert.equal(order.customer.phone, "+2348012345678");
  assert.equal(order.items[0]?.lineTotalKobo, 125000);
  assert.deepEqual(order.history.map((event) => event.summary), ["Order created", "Product payment status changed to succeeded"]);
  assert.equal(JSON.stringify(order).includes("providerReference"), false);
  assert.equal(JSON.stringify(order).includes("providerSessionId"), false);
});

test("missing database configuration returns an unavailable service response", async () => {
  await assert.rejects(new AdminOrdersService(undefined).list({ page: 1, pageSize: 3 }), (error: unknown) =>
    (error as { getStatus?: () => number }).getStatus?.() === 503);
  await assert.rejects(new AdminOrdersService(undefined).get("ARY-2026-00001"), (error: unknown) =>
    (error as { getStatus?: () => number }).getStatus?.() === 503);
});

const methods: string[] = [];
@Module({
  controllers: [AdminOrdersController],
  providers: [
    AdminBffGuard,
    { provide: AdminAuthService, useValue: { async authenticate(request: unknown, csrf = true) { methods.push(`auth:${csrf}`); if ((request as { headers: { authorization?: string } }).headers.authorization !== "Bearer valid-session") throw new UnauthorizedException(); return { adminId: 1 }; } } },
    { provide: AdminOrdersService, useValue: { async list(query: unknown) { methods.push(`list:${JSON.stringify(query)}`); return { data: [], total: 0 }; }, async fulfilmentQueue(query: unknown) { methods.push(`queue:${JSON.stringify(query)}`); return { data: [], total: 0, counts: {} }; }, async get(reference: string) { methods.push(`get:${reference}`); return { orderReference: reference }; } } },
  ],
})
class AdminOrdersHttpTestModule {}

test("authenticated owner order list and detail reject missing owner sessions and malformed filters", async (context) => {
  const previous = process.env.ADMIN_BFF_KEYS;
  process.env.ADMIN_BFF_KEYS = JSON.stringify({ current: Buffer.alloc(32, 4).toString("base64url") });
  context.after(() => { if (previous === undefined) delete process.env.ADMIN_BFF_KEYS; else process.env.ADMIN_BFF_KEYS = previous; });
  methods.length = 0;
  const app = await createApiApplication(AdminOrdersHttpTestModule);
  await app.listen(0, "127.0.0.1"); context.after(async () => app.close());
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;
  const bffHeaders = { "x-auray-bff-key-id": "current", "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS!).current };
  const ok = await fetch(`${base}/admin/orders?page=2&pageSize=5&orderStatus=confirmed`, { headers: { ...bffHeaders, authorization: "Bearer valid-session" } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { data: { data: [], total: 0 } });
  const detail = await fetch(`${base}/admin/orders/ARY-2026-00001`, { headers: { ...bffHeaders, authorization: "Bearer valid-session" } });
  assert.equal(detail.status, 200);
  assert.equal((await detail.json() as { data: { orderReference: string } }).data.orderReference, "ARY-2026-00001");
  const expired = await fetch(`${base}/admin/orders`, { headers: bffHeaders });
  assert.equal(expired.status, 401);
  const recovery = await fetch(`${base}/admin/orders/ARY-2026-00001/guest-access/reissue`, {
    method: "POST", headers: { ...bffHeaders, authorization: "Bearer valid-session", origin: "https://admin.example.test", "x-csrf-token": "test-csrf" },
  });
  assert.equal(recovery.status, 503);
  assert.equal((await recovery.json() as { code: string }).code, "GUEST_ORDER_RECOVERY_DISABLED");
  const invalid = await fetch(`${base}/admin/orders?page=0`, { headers: { ...bffHeaders, authorization: "Bearer valid-session" } });
  assert.equal(invalid.status, 400);
  assert.ok(methods.includes("auth:false"));
  assert.ok(methods.includes("auth:true"), "recovery route requires owner mutation authorization and CSRF");
  assert.ok(methods.includes('list:{"page":2,"pageSize":5,"orderStatus":"confirmed"}'));
  const queue = await fetch(`${base}/admin/orders/fulfilment-queue?status=processing&page=2`, { headers: { ...bffHeaders, authorization: "Bearer valid-session" } });
  assert.equal(queue.status, 200);
  assert.ok(methods.includes('queue:{"status":"processing","page":2,"pageSize":20}'));
  const badQueue = await fetch(`${base}/admin/orders/fulfilment-queue?status=on_hold`, { headers: { ...bffHeaders, authorization: "Bearer valid-session" } });
  assert.equal(badQueue.status, 400);
});
