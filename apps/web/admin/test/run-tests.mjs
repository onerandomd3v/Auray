import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const testRoot = resolve(appRoot, "test");
const testFiles = readdirSync(testRoot)
  .filter((file) => file.endsWith(".test.ts") || file.endsWith(".test.tsx"))
  .sort()
  .map((file) => resolve(testRoot, file));

const result = spawnSync(process.execPath, [
  "--max-old-space-size=2048",
  "--import",
  "tsx",
  "--test",
  "--test-concurrency=1",
  ...testFiles,
], {
  cwd: appRoot,
  env: {
    ...process.env,
    TSX_TSCONFIG_PATH: resolve(appRoot, "tsconfig.test.json"),
  },
  stdio: "inherit",
});

if (result.error) {
  globalThis.console.error("Could not start the admin test runner:", result.error);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
