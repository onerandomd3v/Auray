import assert from "node:assert/strict";
import test from "node:test";
import { queryInventoryAnalytics } from "../../src/analytics/queries/inventory-analytics.js";

test("inventory analytics snapshots asOf before awaiting its executor", async () => {
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  let resumeExecutor!: () => void;
  const executorPending = new Promise<void>((resolve) => { resumeExecutor = resolve; });
  const executor = {
    async execute() {
      markStarted();
      await executorPending;
      return { rows: [] };
    },
  } as unknown as Parameters<typeof queryInventoryAnalytics>[0];
  const asOf = new Date("2026-12-15T12:00:00.000Z");

  const resultPending = queryInventoryAnalytics(executor, { asOf });
  await started;
  asOf.setTime(Number.NaN);
  resumeExecutor();

  assert.equal((await resultPending).asOf, "2026-12-15T12:00:00.000Z");
});

test("inventory analytics rejects an invalid asOf value before querying", async () => {
  let executed = false;
  const executor = {
    async execute() {
      executed = true;
      return { rows: [] };
    },
  } as unknown as Parameters<typeof queryInventoryAnalytics>[0];

  await assert.rejects(queryInventoryAnalytics(executor, { asOf: new Date(Number.NaN) }), RangeError);
  assert.equal(executed, false);
});
