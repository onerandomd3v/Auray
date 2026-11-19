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
 * Live when an API origin is configured (or AURAY_API_MODE=live); mock otherwise.
 * AURAY_API_MODE=mock forces the mock even when an origin is configured.
 */
export function resolveApiMode(env: Env = process.env): ApiMode {
  if (env.AURAY_API_MODE === "mock") return "mock";
  if (env.AURAY_API_MODE === "live" || apiOrigin(env)) return "live";
  return "mock";
}

/**
 * Production must never quietly serve the synthetic catalogue: without an API origin a production server
 * fails loudly, unless AURAY_API_MODE=mock was chosen on purpose (for a demo build).
 */
export function assertApiConfigured(env: Env = process.env): void {
  if (env.NODE_ENV === "production" && resolveApiMode(env) === "mock" && env.AURAY_API_MODE !== "mock") {
    throw new Error("No API configured: set AURAY_API_INTERNAL_ORIGIN (or AURAY_API_URL), or AURAY_API_MODE=mock for a demo.");
  }
}
