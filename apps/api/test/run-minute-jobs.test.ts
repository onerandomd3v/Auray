import assert from "node:assert/strict";
import test from "node:test";
import { minuteJobs, runChildProcess, runMinuteLoop, runMinuteWorker, type ScheduledJob } from "../scripts/run-minute-jobs.js";

test("minute worker runs the existing bounded jobs without recovery flags", () => {
  assert.deepEqual(minuteJobs, [
    { name: "SendByte outbox dispatch", script: "./dispatch-sendbyte-outbox.js", args: ["--limit=50"] },
    { name: "Customer auth metadata cleanup", script: "./cleanup-customer-auth.js", args: [] },
    { name: "Bachs payment reconciliation", script: "./reconcile-bachs-payments.js", args: ["--limit=50", "--summary-only"] },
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

test("failed jobs do not block their sibling or the next cycle", async () => {
  const jobs: ScheduledJob[] = [
    { name: "first", script: "first.js", args: [] },
    { name: "second", script: "second.js", args: [] },
  ];
  const attempts: string[] = [];
  const results: Array<[string, "completed" | "failed"]> = [];
  const controller = new AbortController();
  const attemptsPerJob = new Map<string, number>();
  await runMinuteWorker({
    jobs,
    intervalMs: 10,
    signal: controller.signal,
    shouldStop: () => controller.signal.aborted,
    execute: async (job) => {
      attempts.push(job.name);
      const count = (attemptsPerJob.get(job.name) ?? 0) + 1;
      attemptsPerJob.set(job.name, count);
      if ([...attemptsPerJob.values()].every((value) => value >= 2)) controller.abort();
      if (job.name === "first") throw new Error("sensitive provider details must not be logged");
    },
    report: (job, result) => results.push([job.name, result]),
  });
  assert.deepEqual(attempts.sort(), ["first", "first", "second", "second"]);
  assert.deepEqual(results.sort(([leftJob, leftResult], [rightJob, rightResult]) => leftJob.localeCompare(rightJob) || leftResult.localeCompare(rightResult)), [
    ["first", "failed"], ["first", "failed"], ["second", "completed"], ["second", "completed"],
  ]);
});

test("customer-auth cleanup repeats while dispatch and reconciliation remain in flight", async () => {
  const jobs: ScheduledJob[] = [
    { name: "dispatch", script: "dispatch.js", args: [] },
    { name: "cleanup", script: "cleanup.js", args: [] },
    { name: "reconcile", script: "reconcile.js", args: [] },
  ];
  const controller = new AbortController();
  let cleanupRuns = 0;
  let releaseSlowJobs!: () => void;
  const slowJobs = new Promise<void>((resolve) => { releaseSlowJobs = resolve; });
  const worker = runMinuteWorker({
    jobs,
    intervalMs: 10,
    signal: controller.signal,
    shouldStop: () => controller.signal.aborted,
    execute: async (job) => {
      if (job.name === "cleanup") {
        cleanupRuns += 1;
        if (cleanupRuns === 2) controller.abort();
        return;
      }
      await slowJobs;
    },
    report: () => undefined,
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 35));
  assert.equal(cleanupRuns, 2, "cleanup makes its next bounded run without waiting for long jobs");
  releaseSlowJobs();
  await worker;
});

test("SIGTERM-style stop drains the active batch and prevents another cycle", async () => {
  let now = 0;
  let stop = false;
  let cycle = 0;
  let releaseJob!: () => void;
  const job = { name: "bounded", script: "bounded.js", args: [] };
  const worker = runMinuteWorker({
    jobs: [job],
    intervalMs: 60_000,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds; },
    shouldStop: () => stop,
    execute: async () => {
      cycle += 1;
      await new Promise<void>((resolve) => { releaseJob = resolve; });
    },
    report: () => undefined,
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  stop = true;
  let drained = false;
  void worker.then(() => { drained = true; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(drained, false, "the worker waits for the active child job to finish");
  releaseJob();
  await worker;
  assert.equal(cycle, 1, "the worker does not begin a second job batch after shutdown starts");
});

test("SIGTERM-style stop interrupts the idle wait", async () => {
  const controller = new AbortController();
  let cycle = 0;
  const job = { name: "bounded", script: "bounded.js", args: [] };
  const worker = runMinuteWorker({
    jobs: [job],
    intervalMs: 60_000,
    shouldStop: () => controller.signal.aborted,
    signal: controller.signal,
    execute: async () => { cycle += 1; },
    report: () => undefined,
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort();
  await worker;
  assert.equal(cycle, 1, "the worker exits from its idle wait without another cycle");
});

test("SIGTERM-style stop waits for a real child process to exit", async () => {
  const controller = new AbortController();
  let completed = false;
  const job = { name: "child", script: "child.js", args: [] };
  const worker = runMinuteWorker({
    jobs: [job],
    intervalMs: 60_000,
    shouldStop: () => controller.signal.aborted,
    signal: controller.signal,
    execute: async () => {
      await runChildProcess(process.execPath, ["-e", "setTimeout(() => process.exit(0), 150)"]);
    },
    report: () => undefined,
  }).then(() => { completed = true; });
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  controller.abort();
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  assert.equal(completed, false, "the worker remains alive while the child is active");
  await worker;
  assert.equal(completed, true, "the worker exits after reaping its child");
});
