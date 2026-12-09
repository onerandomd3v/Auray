import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

export type ScheduledJob = Readonly<{
  name: string;
  script: string;
  args: readonly string[];
}>;

export const minuteJobs: readonly ScheduledJob[] = [
  { name: "SendByte outbox dispatch", script: "./dispatch-sendbyte-outbox.js", args: ["--limit=50"] },
  { name: "Bachs payment reconciliation", script: "./reconcile-bachs-payments.js", args: ["--limit=50"] },
];

type JobResult = "completed" | "failed";
export type JobExecutor = (job: ScheduledJob) => Promise<void>;

export async function runScheduledJobBatch(
  jobs: readonly ScheduledJob[],
  execute: JobExecutor,
  report: (job: ScheduledJob, result: JobResult) => void,
): Promise<void> {
  await Promise.all(jobs.map(async (job) => {
    try {
      await execute(job);
      report(job, "completed");
    } catch {
      report(job, "failed");
    }
  }));
}

export interface MinuteLoopOptions {
  intervalMs: number;
  runCycle: () => Promise<void>;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  shouldStop?: () => boolean;
  onSkippedIntervals?: (count: number) => void;
}

export async function runMinuteLoop(options: MinuteLoopOptions): Promise<void> {
  const intervalMs = options.intervalMs;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error("Worker interval must be a positive integer.");
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const shouldStop = options.shouldStop ?? (() => false);
  let nextStart = now();

  while (!shouldStop()) {
    const delay = Math.max(0, nextStart - now());
    if (delay > 0) await sleep(delay);
    if (shouldStop()) return;

    await options.runCycle();
    nextStart += intervalMs;
    const currentTime = now();
    if (nextStart < currentTime) {
      const skipped = Math.ceil((currentTime - nextStart) / intervalMs);
      options.onSkippedIntervals?.(skipped);
      nextStart += skipped * intervalMs;
    }
  }
}

const activeChildren = new Set<ChildProcess>();

function executeJob(job: ScheduledJob): Promise<void> {
  const scriptPath = fileURLToPath(new URL(job.script, import.meta.url));
  const child = spawn(process.execPath, [scriptPath, ...job.args], {
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  });
  activeChildren.add(child);
  return new Promise((resolve, reject) => {
    child.once("error", () => {
      activeChildren.delete(child);
      reject(new Error("job process failed to start"));
    });
    child.once("exit", (code, signal) => {
      activeChildren.delete(child);
      if (code === 0) resolve();
      else reject(new Error(`job process exited (${code ?? signal ?? "unknown"})`));
    });
  });
}

async function main(): Promise<void> {
  let stopping = false;
  const stop = () => {
    stopping = true;
    for (const child of activeChildren) child.kill("SIGTERM");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await runMinuteLoop({
      intervalMs: 60_000,
      shouldStop: () => stopping,
      runCycle: () => runScheduledJobBatch(minuteJobs, executeJob, (job, result) => {
        if (result === "completed") process.stdout.write(`Scheduled job completed: ${job.name}.\n`);
        else process.stderr.write(`Scheduled job failed: ${job.name}; it will retry on the next cycle.\n`);
      }),
      onSkippedIntervals: (count) => process.stderr.write(`Scheduled worker overran its interval; skipped ${count} cycle(s).\n`),
    });
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch(() => {
    process.stderr.write("Scheduled worker stopped after an unexpected error.\n");
    process.exitCode = 1;
  });
}
