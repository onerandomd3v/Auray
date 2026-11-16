import "reflect-metadata";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config as loadEnv } from "dotenv";
import { createDatabase } from "../src/database/client.js";
import { PolicyService, INITIAL_POLICY_SOURCE_PATH } from "../src/policies/policy.service.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
loadEnv({ path: resolve(repositoryRoot, ".env.local") });

export async function activateInitialPolicy(): Promise<void> {
  if (!process.argv.includes("--confirm-initial-activation")) {
    throw new Error("Initial policy activation requires the explicit --confirm-initial-activation flag.");
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required for initial policy activation.");

  const content = await readFile(resolve(repositoryRoot, INITIAL_POLICY_SOURCE_PATH), "utf8");
  const { db, pool } = createDatabase(connectionString);
  try {
    const result = await new PolicyService(db).activateInitialPolicy(content);
    const message = result.outcome === "activated" ? "activated"
      : result.outcome === "already_active" ? "already active"
        : "already published as historical version; active policy unchanged";
    process.stdout.write(`Initial policy ${message}: version ${result.version}.\n`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void activateInitialPolicy().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Initial policy activation failed.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
