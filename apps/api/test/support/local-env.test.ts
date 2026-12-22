import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { apiLocalEnvPath, loadApiLocalEnv, resolveApiPackageRoot, shouldLoadLocalApiEnv } from "../../src/config/local-env.js";

test("local API environment is development-only and caller values take precedence", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "auray-api-env-"));
  const apiRoot = join(temporary, "apps", "api");
  const nested = join(apiRoot, "dist", "admin-scripts", "scripts");
  await mkdir(nested, { recursive: true });
  await writeFile(join(apiRoot, "package.json"), JSON.stringify({ name: "@auray/api" }));
  await writeFile(join(apiRoot, ".env.local"), "DATABASE_URL=postgresql://local/value\nLOCAL_ONLY=loaded\n");
  try {
    assert.equal(resolveApiPackageRoot(nested), apiRoot);
    assert.equal(apiLocalEnvPath(nested), join(apiRoot, ".env.local"));
    const env = { NODE_ENV: "development", DATABASE_URL: "postgresql://injected/value" } as NodeJS.ProcessEnv;
    loadApiLocalEnv(env, nested);
    assert.equal(env.DATABASE_URL, "postgresql://injected/value");
    assert.equal(env.LOCAL_ONLY, "loaded");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("local API environment is never loaded in production, tests, or CI", () => {
  assert.equal(shouldLoadLocalApiEnv({ NODE_ENV: "production" } as NodeJS.ProcessEnv), false);
  assert.equal(shouldLoadLocalApiEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv), false);
  assert.equal(shouldLoadLocalApiEnv({ NODE_TEST_CONTEXT: "child-v8" } as NodeJS.ProcessEnv), false);
  assert.equal(shouldLoadLocalApiEnv({ CI: "true" } as NodeJS.ProcessEnv), false);
  assert.equal(shouldLoadLocalApiEnv({ NODE_ENV: "development" } as NodeJS.ProcessEnv), true);
  assert.equal(shouldLoadLocalApiEnv(process.env), false, "the API package test command must be recognized by its runner environment");
});
