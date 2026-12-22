import assert from "node:assert/strict";
import { statSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import { minuteJobs } from "../../dist/admin-scripts/scripts/workers/run-minute-jobs.js";

const scriptsRoot = new URL("../../dist/admin-scripts/scripts/", import.meta.url);
const workerPath = new URL("workers/run-minute-jobs.js", scriptsRoot);

test("API build contains the script entry points in their purpose-specific directories", () => {
  const entryPoints = [
    "workers/run-minute-jobs.js",
    "jobs/cleanup-customer-auth.js",
    "jobs/dispatch-sendbyte-outbox.js",
    "jobs/reconcile-bachs-payments.js",
    "jobs/reconcile-product-media.js",
    "setup/activate-initial-policy.js",
    "setup/bootstrap-admin.js",
    "maintenance/backfill-customers.js",
    "maintenance/operator-admin-recovery.js",
    "maintenance/rotate-admin-auth-encryption.js",
    "development/bachs-webhook-listener.js",
    "development/sendbyte-webhook-listener.js",
    "development/verify-bachs-sandbox-checkout.js",
  ];

  for (const entryPoint of entryPoints) {
    assert.ok(statSync(new URL(entryPoint, scriptsRoot)).isFile(), entryPoint);
  }
});

test("compiled minute worker resolves its three scheduled child entry points", () => {
  const scheduledPaths = minuteJobs.map((job) => new URL(job.script, workerPath));
  assert.deepEqual(scheduledPaths, [
    new URL("jobs/dispatch-sendbyte-outbox.js", scriptsRoot),
    new URL("jobs/cleanup-customer-auth.js", scriptsRoot),
    new URL("jobs/reconcile-bachs-payments.js", scriptsRoot),
  ]);
  for (const scheduledPath of scheduledPaths) {
    assert.ok(statSync(scheduledPath).isFile(), scheduledPath.pathname);
  }
});
