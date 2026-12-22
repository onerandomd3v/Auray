import assert from "node:assert/strict";
import test from "node:test";
import { OperationsAnalyticsService } from "../../src/analytics/queries/operations-analytics.service.js";
import { fulfilmentEligibilityCtesSql } from "../../src/commerce/fulfilment-eligibility.sql.js";
import { AdminOrdersService } from "../../src/commerce/admin-orders.service.js";
import type { Pool } from "pg";

const asOf = new Date("2026-12-14T12:00:00.000Z");

test("analytics and fulfilment queue use the same authoritative eligibility CTE", async () => {
  let queueSql = "";
  let analyticsSql = "";
  const pool = {
    async query(text: string) {
      if (text.includes("jsonb_build_object")) {
        queueSql = text;
        return { rows: [{ counts: { unfulfilled: 1, processing: 2, dispatched: 3, delivered: 4, returned: 5 }, total: "1", data: [] }] };
      }
      analyticsSql = text;
      return { rows: [{ unfulfilled: "1", processing: "2", dispatched: "3", delivered: "4", returned: "5", cancelled: "6", pendingPayments: "7", failedPayments: "8", pendingRefunds: "9", paymentReviewOrders: "10" }] };
    },
  } as unknown as Pool;
  await new AdminOrdersService(pool).fulfilmentQueue({ status: "unfulfilled", page: 1, pageSize: 10 });
  const result = await new OperationsAnalyticsService(pool).getCurrentOperations(asOf);

  assert.ok(queueSql.includes(fulfilmentEligibilityCtesSql));
  assert.ok(analyticsSql.includes(fulfilmentEligibilityCtesSql));
  assert.deepEqual({
    unfulfilled: result.unfulfilled, processing: result.processing, dispatched: result.dispatched,
    delivered: result.delivered, returned: result.returned, cancelled: result.cancelled,
    pendingPayments: result.pendingPayments, failedPayments: result.failedPayments,
    pendingRefunds: result.pendingRefunds, paymentReviewOrders: result.paymentReviewOrders,
  }, {
    unfulfilled: 1, processing: 2, dispatched: 3, delivered: 4, returned: 5, cancelled: 6,
    pendingPayments: 7, failedPayments: 8, pendingRefunds: 9, paymentReviewOrders: 10,
  });
  assert.equal(result.asOf, asOf.toISOString());
  assert.match(analyticsSql, /coalesce\(ps\.status,'pending'\)='pending'/);
  assert.match(analyticsSql, /coalesce\(ps\.status,'pending'\)='failed'/);
  assert.match(analyticsSql, /pa\.status in \('disputed','underpaid','on_hold'\)/);
  assert.match(analyticsSql, /rr\.status in \('requested','pending','ambiguous'\)/);
  assert.match(analyticsSql, /order_status='cancelled'/);
});

test("recent orders are bounded, deterministic, exact, and privacy-minimized", async () => {
  let sql = "";
  let values: unknown[] = [];
  const pool = {
    async query(text: string, params: unknown[]) {
      sql = text;
      values = params;
      return { rows: [{
        orderReference: "ARY-2026-00012", createdAt: new Date("2026-12-13T11:00:00.123Z"), customerName: "Ada Buyer",
        productTotalKobo: "9007199254740993", orderStatus: "confirmed", paymentStatus: "paid", fulfilmentStatus: "processing",
        customerEmail: "private@example.test", customerPhone: "+2348012345678", providerReference: "private-provider-ref", id: "private-id",
      }] };
    },
  } as unknown as Pool;
  const result = await new OperationsAnalyticsService(pool).getRecentOrders(3, asOf);
  assert.deepEqual(values, [3, true]);
  assert.match(sql, /order by o\.created_at desc,o\.id desc limit \$1/);
  assert.match(sql, /adminOrderPaymentStateSql|case[\s\S]*when bool_or\(pa\.status='disputed'\)/);
  assert.deepEqual(result, {
    asOf: asOf.toISOString(),
    data: [{
      orderReference: "ARY-2026-00012", createdAt: "2026-12-13T11:00:00.123Z", customerName: "Ada Buyer",
      productTotalKobo: "9007199254740993", orderStatus: "confirmed", paymentStatus: "paid", fulfilmentStatus: "processing",
    }],
  });
  assert.equal(JSON.stringify(result).includes("private@example.test"), false);
  assert.equal(JSON.stringify(result).includes("private-provider-ref"), false);
});

test("recent orders default to ten and safely label blank names; empty results remain available", async () => {
  let values: unknown[] = [];
  const pool = { async query(_text: string, params: unknown[]) { values = params; return { rows: [] }; } } as unknown as Pool;
  const service = new OperationsAnalyticsService(pool);
  assert.deepEqual(await service.getRecentOrders(undefined, asOf), { asOf: asOf.toISOString(), data: [] });
  assert.deepEqual(values, [10, true]);
  assert.deepEqual(await service.getRecentOrders(1, asOf), { asOf: asOf.toISOString(), data: [] });
});

test("recent-order MCP projection can avoid selecting stored customer names", async () => {
  let sql = "";
  let values: unknown[] = [];
  const pool = { async query(text: string, params: unknown[]) { sql = text; values = params; return { rows: [] }; } } as unknown as Pool;
  await new OperationsAnalyticsService(pool).getRecentOrders(2, asOf, undefined, false);
  assert.deepEqual(values, [2, false]);
  assert.match(sql, /case when \$2::boolean then coalesce\(nullif\(btrim\(o\.customer_name\)/);
});

test("empty current operations return available zero counts", async () => {
  const pool = { async query() { return { rows: [{
    unfulfilled: "0", processing: "0", dispatched: "0", delivered: "0", returned: "0", cancelled: "0",
    pendingPayments: "0", failedPayments: "0", pendingRefunds: "0", paymentReviewOrders: "0",
  }] }; } } as unknown as Pool;
  const result = await new OperationsAnalyticsService(pool).getCurrentOperations(asOf);
  assert.deepEqual(result, {
    asOf: asOf.toISOString(), unfulfilled: 0, processing: 0, dispatched: 0, delivered: 0, returned: 0,
    cancelled: 0, pendingPayments: 0, failedPayments: 0, pendingRefunds: 0, paymentReviewOrders: 0,
  });
});

test("recent order customer projection falls back to a safe label", async () => {
  const pool = { async query() { return { rows: [{
    orderReference: "ARY-2026-00001", createdAt: asOf, customerName: "   ", productTotalKobo: "0",
    orderStatus: "pending", paymentStatus: "pending", fulfilmentStatus: "unfulfilled",
  }] }; } } as unknown as Pool;
  const result = await new OperationsAnalyticsService(pool).getRecentOrders(10, asOf);
  assert.equal(result.data[0]?.customerName, "Guest customer");
});

test("recent order limits and missing database are rejected safely", async () => {
  const service = new OperationsAnalyticsService({ async query() { return { rows: [] }; } } as unknown as Pool);
  for (const limit of [0, 11, 1.5, Number.NaN])
    await assert.rejects(service.getRecentOrders(limit), (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 400);
  await assert.rejects(new OperationsAnalyticsService(undefined).getCurrentOperations(),
    (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 503);
});
