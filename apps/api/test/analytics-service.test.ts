import assert from "node:assert/strict";
import test from "node:test";
import { AnalyticsService } from "../src/analytics/analytics.service.js";
import { FinancialAnalyticsService } from "../src/analytics/queries/financial-analytics.service.js";
import { OperationsAnalyticsService } from "../src/analytics/queries/operations-analytics.service.js";
import { parseReportingPeriod } from "../src/analytics/reporting-period.js";
import type { Pool, PoolClient } from "pg";

const asOf = new Date("2026-12-15T12:00:00.000Z");

test("overview gives financial and current operations reads one repeatable-read database snapshot and one asOf", async () => {
  const statements: string[] = [];
  const client = {
    async query(text: string) { statements.push(text); return { rows: [] }; },
    release() { statements.push("released"); },
  } as unknown as PoolClient;
  const pool = { async connect() { return client; } } as unknown as Pool;
  let financialClient: unknown; let operationsClient: unknown; let operationsAsOf: unknown;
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
  const service = new AnalyticsService(pool, undefined,
    financial as unknown as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService);
  const period = parseReportingPeriod({ period: "today" }, asOf);
  const result = await service.getOverview(period, asOf);
  assert.ok(statements[0]?.includes("repeatable read read only"));
  assert.equal(statements.at(-2), "commit");
  assert.equal(financialClient, client);
  assert.equal(operationsClient, client);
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
    {} as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService);
  const inventory = await service.getInventory(10, asOf);
  const recent = await service.getRecentOrders(3, asOf);
  assert.equal(inventory.asOf, asOf.toISOString());
  assert.equal(inventory.lowStockThreshold, 5);
  assert.deepEqual(recent.data, [{ limit: 3 }]);
  assert.deepEqual(asOfValues, [asOf]);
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
    financial as unknown as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService);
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
    financial as unknown as FinancialAnalyticsService, operations as unknown as OperationsAnalyticsService);
  await assert.rejects(service.getOverview(parseReportingPeriod({ period: "today" }, asOf), asOf), (error: unknown) => error === originalError);
  assert.deepEqual(statements, ["begin isolation level repeatable read read only", "rollback"]);
  assert.equal(releaseCount, 1);
});
