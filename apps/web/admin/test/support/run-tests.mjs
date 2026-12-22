import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const testRoot = resolve(appRoot, "test");
const testFiles = readdirSync(testRoot, { recursive: true, withFileTypes: true })
  .filter((file) => file.isFile() && (file.name.endsWith(".test.ts") || file.name.endsWith(".test.tsx")))
  .map((file) => resolve(file.parentPath, file.name))
  .sort();

if (testFiles.length === 0) {
  throw new Error("No admin test files were found.");
}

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
