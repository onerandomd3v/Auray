import assert from "node:assert/strict";
import test from "node:test";
import { minuteJobs, runMinuteLoop, runScheduledJobBatch, type ScheduledJob } from "../scripts/run-minute-jobs.js";

test("minute worker runs the existing bounded jobs without recovery flags", () => {
  assert.deepEqual(minuteJobs, [
    { name: "SendByte outbox dispatch", script: "./dispatch-sendbyte-outbox.js", args: ["--limit=50"] },
    { name: "Bachs payment reconciliation", script: "./reconcile-bachs-payments.js", args: ["--limit=50"] },
  ]);
});

test("minute worker keeps a fixed cadence without overlapping cycles", async () => {
  let now = 0;
  let completed = 0;
  const starts: number[] = [];
  await runMinuteLoop({
    intervalMs: 60_000,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds; },
    shouldStop: () => completed === 3,
    runCycle: async () => { starts.push(now); now += 10_000; completed += 1; },
  });
  assert.deepEqual(starts, [0, 60_000, 120_000]);
});

test("minute worker skips elapsed slots after an overrun instead of overlapping", async () => {
  let now = 0;
  let completed = 0;
  const starts: number[] = [];
  const skipped: number[] = [];
  await runMinuteLoop({
    intervalMs: 60_000,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds; },
    shouldStop: () => completed === 2,
    onSkippedIntervals: (count) => skipped.push(count),
    runCycle: async () => { starts.push(now); now += completed === 0 ? 125_000 : 1_000; completed += 1; },
  });
  assert.deepEqual(starts, [0, 180_000]);
  assert.deepEqual(skipped, [2]);
});

test("a failed job does not prevent the other job or the next cycle", async () => {
  const jobs: ScheduledJob[] = [
    { name: "first", script: "first.js", args: [] },
    { name: "second", script: "second.js", args: [] },
  ];
  const attempts: string[] = [];
  const results: Array<[string, "completed" | "failed"]> = [];
  await runScheduledJobBatch(jobs, async (job) => {
    attempts.push(job.name);
    if (job.name === "first") throw new Error("sensitive provider details must not be logged");
  }, (job, result) => results.push([job.name, result]));
  assert.deepEqual(attempts.sort(), ["first", "second"]);
  assert.deepEqual(results.sort(([left], [right]) => left.localeCompare(right)), [["first", "failed"], ["second", "completed"]]);
});
