import assert from "node:assert/strict";
import test from "node:test";
import { minuteJobs, runChildProcess, runMinuteLoop, runMinuteWorker, type ScheduledJob } from "../../scripts/workers/run-minute-jobs.js";

test("minute worker runs the existing bounded jobs without recovery flags", () => {
  assert.deepEqual(minuteJobs, [
    { name: "SendByte outbox dispatch", script: "../jobs/dispatch-sendbyte-outbox.js", args: ["--limit=50"] },
    { name: "Customer auth metadata cleanup", script: "../jobs/cleanup-customer-auth.js", args: [] },
    { name: "Bachs payment reconciliation", script: "../jobs/reconcile-bachs-payments.js", args: ["--limit=50", "--summary-only"] },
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
  let now = 0;
  let sleeping = 0;
  let releaseSleep!: () => void;
  let sleepBarrier = new Promise<void>((resolve) => { releaseSleep = resolve; });
  const attemptsPerJob = new Map<string, number>();
  try {
    await runMinuteWorker({
      jobs,
      intervalMs: 10,
      now: () => now,
      sleep: async () => {
        const barrier = sleepBarrier;
        sleeping += 1;
        if (sleeping === jobs.length) {
          sleeping = 0;
          now += 10;
          releaseSleep();
          sleepBarrier = new Promise<void>((resolve) => { releaseSleep = resolve; });
        }
        await barrier;
      },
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
  } finally {
    controller.abort();
    if (sleeping > 0) releaseSleep();
  }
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
  let now = 0;
  let cleanupRuns = 0;
  let releaseSlowJobs!: () => void;
  let releaseCleanup!: () => void;
  const cleanupReachedTwice = new Promise<void>((resolve) => { releaseCleanup = resolve; });
  const slowJobs = new Promise<void>((resolve) => { releaseSlowJobs = resolve; });
  const worker = runMinuteWorker({
    jobs,
    intervalMs: 10,
    now: () => now,
    sleep: async (milliseconds) => { now += milliseconds; },
    signal: controller.signal,
    shouldStop: () => controller.signal.aborted,
    execute: async (job) => {
      if (job.name === "cleanup") {
        cleanupRuns += 1;
        if (cleanupRuns === 2) {
          controller.abort();
          releaseCleanup();
        }
        return;
      }
      await slowJobs;
    },
    report: () => undefined,
  });
  try {
    await cleanupReachedTwice;
    assert.equal(cleanupRuns, 2, "cleanup makes its next bounded run without waiting for long jobs");
  } finally {
    controller.abort();
    releaseSlowJobs();
    await worker;
  }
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
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    stop = true;
    let drained = false;
    void worker.then(() => { drained = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(drained, false, "the worker waits for the active child job to finish");
  } finally {
    stop = true;
    releaseJob();
    await worker;
  }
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
    sleep: async (_milliseconds, signal) => new Promise<void>((resolve) => {
      if (signal?.aborted) resolve();
      else signal?.addEventListener("abort", () => resolve(), { once: true });
    }),
    execute: async () => { cycle += 1; },
    report: () => undefined,
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort();
  await worker;
  assert.equal(cycle, 1, "the worker exits from its idle wait without another cycle");
});

test("child process runner resolves after a successful child exits", async () => {
  await runChildProcess(process.execPath, ["-e", "process.exit(0)"]);
});

test("child process runner rejects after an unsuccessful child exits", async () => {
  await assert.rejects(runChildProcess(process.execPath, ["-e", "process.exit(2)"]), /job process exited \(2\)/);
});
