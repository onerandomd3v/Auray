import assert from "node:assert/strict";
import test from "node:test";
import { AnalyticsService } from "../../src/analytics/analytics.service.js";
import { FinancialAnalyticsService } from "../../src/analytics/queries/financial-analytics.service.js";
import { OperationsAnalyticsService } from "../../src/analytics/queries/operations-analytics.service.js";
import { CustomerAnalyticsService } from "../../src/analytics/queries/customer-analytics.service.js";
import { ProductAnalyticsService } from "../../src/analytics/queries/product-analytics.service.js";
import { parseReportingPeriod } from "../../src/analytics/reporting-period.js";
import type { Pool, PoolClient } from "pg";

const asOf = new Date("2026-12-15T12:00:00.000Z");

test("overview gives financial and current operations reads one repeatable-read database snapshot and one asOf", async () => {
  const statements: string[] = [];
  const client = {
    async query(text: string) { statements.push(text); return { rows: [] }; },
    release() { statements.push("released"); },
  } as unknown as PoolClient;
  const pool = { async connect() { return client; } } as unknown as Pool;
  let financialClient: unknown; let operationsClient: unknown; let customerClient: unknown; let operationsAsOf: unknown; let customerPeriod: unknown;
  const financial = {
    async getOverview(_period: unknown, queryable: unknown) {
      financialClient = queryable;
      return {
        current: { grossSalesKobo: "10001", confirmedRefundsKobo: "12000", netRevenueKobo: "-1999", paidOrders: 2 },
        previous: { grossSalesKobo: "5000", confirmedRefundsKobo: "0", netRevenueKobo: "5000", paidOrders: 1 },
      };
    },
  };
  const operations = {
    async getCurrentOperations(value: Date, queryable: unknown) {
      operationsAsOf = value; operationsClient = queryable;
      return { asOf: value.toISOString(), unfulfilled: 0, processing: 0, dispatched: 0, delivered: 0, returned: 0, cancelled: 0,
        pendingPayments: 0, failedPayments: 0, pendingRefunds: 0, paymentReviewOrders: 0 };
    },
    async getRecentOrders() { return { asOf: asOf.toISOString(), data: [] }; },
  };
  const customers = {
    async getPeriodCustomers(value: unknown, queryable: unknown) {
      customerPeriod = value; customerClient = queryable;
      return { state: "available", current: { purchasingCustomers: 3, firstTimeCustomers: 2, returningCustomers: 1, unlinkedPaidOrders: 1 }, previous: { purchasingCustomers: 1, firstTimeCustomers: 1, returningCustomers: 0, unlinkedPaidOrders: 0 } };
    },
    async getCustomerTrends() { return { state: "available", buckets: [] }; },
  };
  const service = new AnalyticsService(pool, undefined,
    financial as unknown as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService,
    customers as unknown as CustomerAnalyticsService, {} as ProductAnalyticsService);
  const period = parseReportingPeriod({ period: "today" }, asOf);
  const result = await service.getOverview(period, asOf);
  assert.ok(statements[0]?.includes("repeatable read read only"));
  assert.equal(statements.at(-2), "commit");
  assert.equal(financialClient, client);
  assert.equal(operationsClient, client);
  assert.equal(customerClient, client);
  assert.deepEqual(customerPeriod, { from: "2026-12-14T23:00:00.000Z", to: "2026-12-15T12:00:00.000Z", comparison: { from: "2026-12-13T23:00:00.000Z", to: "2026-12-14T12:00:00.000Z" } });
  assert.equal(result.customers.state, "available");
  if (result.customers.state === "available") assert.equal(result.customers.purchasingCustomers.value, 3);
  assert.equal(operationsAsOf, asOf);
  assert.equal(result.asOf, asOf.toISOString());
  assert.equal(result.metrics.netProductRevenueKobo.value, "-1999");
  assert.equal(result.metrics.grossAverageOrderValueKobo.value, "5001");
  assert.equal(result.operations.asOf, asOf.toISOString());
});

test("current inventory and recent-order integrations receive no reporting period", async () => {
  const asOfValues: unknown[] = [];
  const queryExecutor = { async execute() { return { rows: [] }; } };
  const operations = {
    async getCurrentOperations() { throw new Error("not used"); },
    async getRecentOrders(limit: number, value: Date) { asOfValues.push(value); return { asOf: value.toISOString(), data: [{ limit }] }; },
  };
  const service = new AnalyticsService(undefined, queryExecutor as never,
    {} as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService, {} as CustomerAnalyticsService, {} as ProductAnalyticsService);
  const inventory = await service.getInventory(10, asOf);
  const recent = await service.getRecentOrders(3, asOf);
  assert.equal(inventory.asOf, asOf.toISOString());
  assert.equal(inventory.lowStockThreshold, 5);
  assert.deepEqual(recent.data, [{ limit: 3 }]);
  assert.deepEqual(asOfValues, [asOf]);
});

test("trends share the reporting bucket ISO boundaries with customer analytics", async () => {
  let customerBuckets: unknown;
  const period = parseReportingPeriod({ from: "2026-12-01", to: "2026-12-03" }, asOf);
  const financial = { async getTrends(_period: unknown, grain: string) { assert.equal(grain, "day"); return [{ label: "2026-12-01" }]; } };
  const customers = { async getCustomerTrends(buckets: unknown) { customerBuckets = buckets; return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" }; } };
  const service = new AnalyticsService(undefined, undefined, financial as unknown as FinancialAnalyticsService,
    {} as OperationsAnalyticsService, customers as unknown as CustomerAnalyticsService, {} as ProductAnalyticsService);
  const result = await service.getTrends(period, undefined, asOf);
  assert.deepEqual(customerBuckets, [
    { label: "2026-12-01", from: "2026-11-30T23:00:00.000Z", to: "2026-12-01T23:00:00.000Z" },
    { label: "2026-12-02", from: "2026-12-01T23:00:00.000Z", to: "2026-12-02T23:00:00.000Z" },
    { label: "2026-12-03", from: "2026-12-02T23:00:00.000Z", to: "2026-12-03T23:00:00.000Z" },
  ]);
  assert.equal(result.customers.state, "unavailable");
  assert.equal(result.buckets.length, 1);
});

test("products consume ISO period bounds and expose deterministic sort and shared metadata", async () => {
  let received: unknown;
  const products = { async getTopProducts(period: unknown, options: unknown) {
    received = { period, options };
    return { sort: "units", data: [{ productId: "p", variantId: "v", productName: "Snapshot", variantName: "M / Blue", sku: "SKU", size: "M", color: "Blue", grossSalesKobo: "10001", purchasedUnits: 3 }] };
  } };
  const service = new AnalyticsService(undefined, undefined, {} as FinancialAnalyticsService, {} as OperationsAnalyticsService,
    {} as CustomerAnalyticsService, products as unknown as ProductAnalyticsService);
  const period = parseReportingPeriod({ period: "this_month" }, asOf);
  const result = await service.getProducts(period, "units", 5, asOf);
  assert.deepEqual(received, { period: { from: period.from.toISOString(), to: period.to.toISOString() }, options: { sort: "units", limit: 5 } });
  assert.equal(result.sort, "units");
  assert.equal(result.data[0]?.grossSalesKobo, "10001");
  assert.equal(result.asOf, asOf.toISOString());
  assert.equal(result.period.key, "this_month");
});

test("overview discards a client when rollback fails and propagates the original query error", async () => {
  const originalError = new Error("financial query failed");
  const rollbackError = new Error("rollback failed");
  const statements: string[] = [];
  let releasedWith: unknown;
  const client = {
    async query(text: string) {
      statements.push(text);
      if (text === "rollback") throw rollbackError;
      return { rows: [] };
    },
    release(error?: Error) { releasedWith = error; },
  } as unknown as PoolClient;
  const pool = { async connect() { return client; } } as unknown as Pool;
  const financial = { async getOverview() { throw originalError; } };
  const operations = { async getCurrentOperations() { return { asOf: asOf.toISOString() }; } };
  const service = new AnalyticsService(pool, undefined,
    financial as unknown as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService,
    { async getPeriodCustomers() { return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" }; } } as unknown as CustomerAnalyticsService, {} as ProductAnalyticsService);
  await assert.rejects(service.getOverview(parseReportingPeriod({ period: "today" }, asOf), asOf), (error: unknown) => error === originalError);
  assert.deepEqual(statements, ["begin isolation level repeatable read read only", "rollback"]);
  assert.equal(releasedWith, rollbackError, "an uncertain transaction connection is discarded from the pool");
});

test("overview releases a normally rolled back client after query failure", async () => {
  const originalError = new Error("operations query failed");
  const statements: string[] = [];
  let releaseCount = 0;
  const client = {
    async query(text: string) { statements.push(text); return { rows: [] }; },
    release(error?: Error) { assert.equal(error, undefined); releaseCount += 1; },
  } as unknown as PoolClient;
  const pool = { async connect() { return client; } } as unknown as Pool;
  const financial = { async getOverview() { return { current: { grossSalesKobo: "0", confirmedRefundsKobo: "0", netRevenueKobo: "0", paidOrders: 0 }, previous: { grossSalesKobo: "0", confirmedRefundsKobo: "0", netRevenueKobo: "0", paidOrders: 0 } }; } };
  const operations = { async getCurrentOperations() { throw originalError; } };
  const service = new AnalyticsService(pool, undefined,
    financial as unknown as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService,
    { async getPeriodCustomers() { return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" }; } } as unknown as CustomerAnalyticsService, {} as ProductAnalyticsService);
  await assert.rejects(service.getOverview(parseReportingPeriod({ period: "today" }, asOf), asOf), (error: unknown) => error === originalError);
  assert.deepEqual(statements, ["begin isolation level repeatable read read only", "rollback"]);
  assert.equal(releaseCount, 1);
});
