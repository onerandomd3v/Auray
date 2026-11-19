import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { resolveSendByteEnvPath } from "../src/providers/sendbyte-env.js";

test("SendByte dispatcher prefers apps/api/.env.local and falls back to repository root", () => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "auray-sendbyte-env-"));
  try {
    const apiRoot = join(temporaryRoot, "apps", "api");
    const sourceScript = join(apiRoot, "scripts", "dispatch-sendbyte-outbox.ts");
    const builtScript = join(apiRoot, "dist", "admin-scripts", "scripts", "dispatch-sendbyte-outbox.js");
    mkdirSync(join(apiRoot, "scripts"), { recursive: true });
    mkdirSync(join(apiRoot, "dist", "admin-scripts", "scripts"), { recursive: true });
    writeFileSync(join(apiRoot, "package.json"), JSON.stringify({ name: "@auray/api" }));
    const apiEnvPath = join(apiRoot, ".env.local");
    const repositoryEnvPath = join(temporaryRoot, ".env.local");
    writeFileSync(repositoryEnvPath, "SOURCE=repo\n");
    writeFileSync(apiEnvPath, "SOURCE=api\n");

    assert.equal(resolveSendByteEnvPath(sourceScript), apiEnvPath);
    assert.equal(resolveSendByteEnvPath(builtScript), apiEnvPath);

    rmSync(apiEnvPath);
    assert.equal(resolveSendByteEnvPath(sourceScript), repositoryEnvPath);
    assert.equal(resolveSendByteEnvPath(builtScript), repositoryEnvPath);

    rmSync(repositoryEnvPath);
    assert.equal(resolveSendByteEnvPath(sourceScript), apiEnvPath, "missing env files retain the primary path for dotenv's normal no-file behavior");
    assert.equal(resolve(resolveSendByteEnvPath(builtScript)), resolve(apiEnvPath));
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
