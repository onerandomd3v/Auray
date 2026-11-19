import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const API_PACKAGE_NAME = "@auray/api";

/** Resolve the API-local env first, including when this script runs from dist/. */
export function resolveSendByteEnvPath(scriptFilePath: string): string {
  const apiRoot = findApiPackageRoot(dirname(resolve(scriptFilePath)));
  const apiEnv = resolve(apiRoot, ".env.local");
  const repositoryEnv = resolve(apiRoot, "../../.env.local");
  return existsSync(apiEnv) ? apiEnv : existsSync(repositoryEnv) ? repositoryEnv : apiEnv;
}

function findApiPackageRoot(startDirectory: string): string {
  let directory = startDirectory;
  while (true) {
    const manifestPath = join(directory, "package.json");
    if (existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: unknown };
        if (manifest.name === API_PACKAGE_NAME) return directory;
      } catch {
        // Keep searching parent directories; a malformed nested manifest is not authoritative.
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error("Could not locate the @auray/api package root for SendByte configuration.");
}
