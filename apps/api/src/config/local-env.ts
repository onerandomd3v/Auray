import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

const API_PACKAGE = "@auray/api";

export function shouldLoadLocalApiEnv(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV !== "production"
    && env.NODE_ENV !== "test"
    && env.NODE_TEST_CONTEXT === undefined
    && env.CI !== "true";
}

export function resolveApiPackageRoot(startDirectory = dirname(fileURLToPath(import.meta.url))): string {
  let directory = resolve(startDirectory);
  while (true) {
    const manifestPath = join(directory, "package.json");
    if (existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: unknown };
        if (manifest.name === API_PACKAGE) return directory;
      } catch {
        // Continue until the actual API package manifest is found.
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error("Could not locate the @auray/api package for local environment configuration.");
}

export function apiLocalEnvPath(startDirectory?: string): string {
  return join(resolveApiPackageRoot(startDirectory), ".env.local");
}

/** Load only the API-local developer file; dotenv preserves values supplied by the caller/environment. */
export function loadApiLocalEnv(env: NodeJS.ProcessEnv = process.env, startDirectory?: string): void {
  if (!shouldLoadLocalApiEnv(env)) return;
  loadEnv({ path: apiLocalEnvPath(startDirectory), processEnv: env, override: false, quiet: true });
}
