import assert from "node:assert/strict";
import test from "node:test";
import { financialFactsSql } from "../../src/reporting/financial-facts.js";
import {
  CustomerAnalyticsService,
  customerReadsEnabled,
  type CustomerAnalyticsQueryable,
} from "../../src/analytics/queries/customer-analytics.service.js";
import {
  ProductAnalyticsService,
  type ProductAnalyticsQueryable,
} from "../../src/analytics/queries/product-analytics.service.js";

const period = {
  from: "2026-07-01T00:00:00.000Z",
  to: "2026-08-01T00:00:00.000Z",
  comparison: { from: "2026-05-31T00:00:00.000Z", to: "2026-07-01T00:00:00.000Z" },
} as const;

test("customer analytics reuses the existing exact customer read-gate setting", () => {
  assert.equal(customerReadsEnabled({ CUSTOMERS_READS_ENABLED: "true" }), true);
  assert.equal(customerReadsEnabled({ CUSTOMERS_READS_ENABLED: "TRUE" }), false);
  assert.equal(customerReadsEnabled({ CUSTOMERS_READS_ENABLED: "false" }), false);
  assert.equal(customerReadsEnabled({}), false);
});

test("disabled customer reads return unavailable without querying or affecting other analytics", async () => {
  let calls = 0;
  const executor = { query: async () => { calls += 1; return { rows: [] }; } } as unknown as CustomerAnalyticsQueryable;
  const service = new CustomerAnalyticsService(undefined);
  const previousGate = process.env.CUSTOMERS_READS_ENABLED;
  process.env.CUSTOMERS_READS_ENABLED = "false";
  try {
    assert.deepEqual(await service.getPeriodCustomers(period, executor), {
      state: "unavailable", reason: "CUSTOMER_READS_DISABLED",
    });
    assert.deepEqual(await service.getCustomerTrends([], executor), {
      state: "unavailable", reason: "CUSTOMER_READS_DISABLED",
    });
  } finally {
    if (previousGate === undefined) delete process.env.CUSTOMERS_READS_ENABLED;
    else process.env.CUSTOMERS_READS_ENABLED = previousGate;
  }
  assert.equal(calls, 0);
});

test("period customer query uses explicit current and comparison bounds and returns cohort counts", async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const executor = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows: [
        { scope: "current", purchasing_customers: "4", first_time_customers: "1", returning_customers: "3", unlinked_paid_orders: "2" },
        { scope: "previous", purchasing_customers: "2", first_time_customers: "1", returning_customers: "1", unlinked_paid_orders: "0" },
      ] };
    },
  } as unknown as CustomerAnalyticsQueryable;
  const service = new CustomerAnalyticsService(undefined);
  const previousGate = process.env.CUSTOMERS_READS_ENABLED;
  process.env.CUSTOMERS_READS_ENABLED = "true";
  try {
    const result = await service.getPeriodCustomers(period, executor);
    assert.deepEqual(result, {
      state: "available",
      current: { purchasingCustomers: 4, firstTimeCustomers: 1, returningCustomers: 3, unlinkedPaidOrders: 2 },
      previous: { purchasingCustomers: 2, firstTimeCustomers: 1, returningCustomers: 1, unlinkedPaidOrders: 0 },
    });
  } finally {
    if (previousGate === undefined) delete process.env.CUSTOMERS_READS_ENABLED;
    else process.env.CUSTOMERS_READS_ENABLED = previousGate;
  }
  assert.deepEqual(calls[0]?.values, [period.from, period.to, period.comparison.from, period.comparison.to]);
  assert.ok(calls[0]?.sql.includes(financialFactsSql));
  assert.doesNotMatch(calls[0]?.sql ?? "", /created_at/);
});

test("customer trends pass resolved UTC buckets and preserve zero-filled bucket values", async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const executor = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows: [
        { bucket_index: 0, purchasing_customers: "1", first_time_customers: "1", returning_customers: "0", unlinked_paid_orders: "0" },
        { bucket_index: 1, purchasing_customers: "0", first_time_customers: "0", returning_customers: "0", unlinked_paid_orders: "0" },
      ] };
    },
  } as unknown as CustomerAnalyticsQueryable;
  const buckets = [
    { label: "2026-07-01", from: "2026-07-01T00:00:00.000Z", to: "2026-07-02T00:00:00.000Z" },
    { label: "2026-07-02", from: "2026-07-02T00:00:00.000Z", to: "2026-07-03T00:00:00.000Z" },
  ] as const;
  const service = new CustomerAnalyticsService(undefined);
  const previousGate = process.env.CUSTOMERS_READS_ENABLED;
  process.env.CUSTOMERS_READS_ENABLED = "true";
  try {
    const result = await service.getCustomerTrends(buckets, executor);
    assert.deepEqual(result, {
      state: "available",
      buckets: [
        { ...buckets[0], purchasingCustomers: 1, firstTimeCustomers: 1, returningCustomers: 0, unlinkedPaidOrders: 0 },
        { ...buckets[1], purchasingCustomers: 0, firstTimeCustomers: 0, returningCustomers: 0, unlinkedPaidOrders: 0 },
      ],
    });
  } finally {
    if (previousGate === undefined) delete process.env.CUSTOMERS_READS_ENABLED;
    else process.env.CUSTOMERS_READS_ENABLED = previousGate;
  }
  assert.deepEqual(JSON.parse(String(calls[0]?.values[0])), [
    { bucket_index: 0, bucket_from: buckets[0].from, bucket_to: buckets[0].to },
    { bucket_index: 1, bucket_from: buckets[1].from, bucket_to: buckets[1].to },
  ]);
});

test("product ranking validates bounds, uses fixed numeric ordering, and preserves exact kobo strings", async () => {
  let sql = "";
  let values: unknown[] = [];
  const executor = {
    query: async (statement: string, parameters: unknown[] = []) => {
      sql = statement;
      values = parameters;
      return { rows: [{
        product_id: "product-1", variant_id: "variant-1", product_name: "Snapshot product",
        sku: "SNAPSHOT-SKU", size: "M", color: "Blue", gross_sales_kobo: "9007199254740993", purchased_units: "12",
      }] };
    },
  } as unknown as ProductAnalyticsQueryable;
  const service = new ProductAnalyticsService(undefined);
  const result = await service.getTopProducts(period, { sort: "revenue", limit: 10 }, executor);
  assert.equal(result.data[0]?.grossSalesKobo, "9007199254740993");
  assert.equal(result.data[0]?.purchasedUnits, 12);
  assert.equal(result.data[0]?.variantName, "M / Blue");
  assert.ok(sql.includes(financialFactsSql));
  assert.match(sql, /t\.gross_sales_kobo::numeric desc,t\.purchased_units::numeric desc/);
  assert.doesNotMatch(sql, /order by .*\$\d/);
  assert.deepEqual(values, [period.from, period.to, 10]);

  await service.getTopProducts(period, { sort: "units", limit: 10 }, executor);
  assert.match(sql, /order by t\.purchased_units::numeric desc,t\.product_id asc,t\.variant_id asc/);
  assert.doesNotMatch(sql, /order by t\.purchased_units::numeric desc,t\.gross_sales_kobo/);

  await assert.rejects(service.getTopProducts(period, { sort: "profit" as "revenue", limit: 10 }, executor),
    (error: unknown) => typeof error === "object" && error !== null && "getStatus" in error && typeof error.getStatus === "function" && error.getStatus() === 400);
  await assert.rejects(service.getTopProducts(period, { sort: "units", limit: 11 }, executor),
    (error: unknown) => typeof error === "object" && error !== null && "getStatus" in error && typeof error.getStatus === "function" && error.getStatus() === 400);
});
