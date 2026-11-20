export type ApiMode = "live" | "mock";
type Env = Record<string, string | undefined>;

/**
 * The NestJS API origin. `AURAY_API_URL` wins; `AURAY_API_INTERNAL_ORIGIN` is the name the production
 * compose file (infra/compose.production.yml) uses for the private service address (http://api:4000).
 */
export function apiOrigin(env: Env = process.env): string | undefined {
  return env.AURAY_API_URL || env.AURAY_API_INTERNAL_ORIGIN || undefined;
}

/**
 * Production always selects the live adapter; development may opt into the mock.
 */
export function resolveApiMode(env: Env = process.env): ApiMode {
  if (env.NODE_ENV === "production") return "live";
  if (env.AURAY_API_MODE === "mock") return "mock";
  if (env.AURAY_API_MODE === "live" || apiOrigin(env)) return "live";
  return "mock";
}

/**
 * Production commerce always requires the configured NestJS API. Mock commerce is development-only, even
 * when someone explicitly sets AURAY_API_MODE=mock in a deployment environment.
 */
export function assertApiConfigured(env: Env = process.env): void {
  if (env.NODE_ENV !== "production") return;
  if (env.AURAY_API_MODE === "mock") throw new Error("AURAY_API_MODE=mock is not allowed in production.");
  if (!apiOrigin(env)) throw new Error("No API configured: set AURAY_API_INTERNAL_ORIGIN (or AURAY_API_URL).");
}
