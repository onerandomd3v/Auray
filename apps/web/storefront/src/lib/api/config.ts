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
 * Live data is the default in every environment. The mock is available only by explicit
 * development opt-in so a missing API origin cannot silently replace business data.
 */
export function resolveApiMode(env: Env = process.env): ApiMode {
  if (env.NODE_ENV === "production") return "live";
  if (env.AURAY_API_MODE === "mock" && env.NODE_ENV === "development") return "mock";
  return "live";
}

/**
 * Any live mode requires the configured NestJS API. Mock commerce is development-only.
 */
export function assertApiConfigured(env: Env = process.env): void {
  if (resolveApiMode(env) === "mock") return;
  if (!apiOrigin(env)) throw new Error("No API configured: set AURAY_API_URL (or AURAY_API_INTERNAL_ORIGIN).");
}
