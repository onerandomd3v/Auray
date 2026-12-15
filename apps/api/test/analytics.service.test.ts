import assert from "node:assert/strict";
import test from "node:test";
import { AnalyticsService } from "../src/analytics/analytics.service.js";

test("overview reads financial and operations data in one read-only repeatable-read snapshot", async () => {
  const events: string[] = [];
  const client = {
    async query(statement: string) { events.push(statement); return { rows: [] }; },
    release() { events.push("RELEASE"); },
  };
  const pool = { async connect() { events.push("CONNECT"); return client; } };
  let financialExecutor: unknown, operationsExecutor: unknown, operationsAsOf: Date | undefined;
  const financial = {
    async overview(period: { to: string }, executor: unknown) {
      events.push("FINANCIAL");
      financialExecutor = executor;
      return { period };
    },
  };
  const operations = {
    async getCurrentOperations(asOf: Date, executor: unknown) {
      events.push("OPERATIONS");
      operationsAsOf = asOf;
      operationsExecutor = executor;
      return { asOf: asOf.toISOString(), unfulfilled: 0 };
    },
  };
  const service = new AnalyticsService(undefined, pool as never, financial as never, operations as never);

  const result = await service.overview(new URLSearchParams("period=today"));

  assert.equal(financialExecutor, client);
  assert.equal(operationsExecutor, client);
  assert.equal(result.asOf, operationsAsOf?.toISOString());
  assert.deepEqual(events, ["CONNECT", "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "FINANCIAL", "OPERATIONS", "COMMIT", "RELEASE"]);
});

test("overview rolls back and releases its snapshot connection when a read fails", async () => {
  const events: string[] = [];
  const failure = new Error("analytics read failed");
  const client = {
    async query(statement: string) { events.push(statement); return { rows: [] }; },
    release() { events.push("RELEASE"); },
  };
  const pool = { async connect() { events.push("CONNECT"); return client; } };
  const financial = { async overview() { events.push("FINANCIAL"); throw failure; } };
  const operations = { async getCurrentOperations() { events.push("OPERATIONS"); return {}; } };
  const service = new AnalyticsService(undefined, pool as never, financial as never, operations as never);

  await assert.rejects(service.overview(new URLSearchParams("period=today")), (error) => error === failure);
  assert.deepEqual(events, ["CONNECT", "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "FINANCIAL", "ROLLBACK", "RELEASE"]);
});
