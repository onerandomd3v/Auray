type Env = Record<string, string | undefined>;

/** The NestJS API origin. `AURAY_API_URL` wins; production Compose uses the private service address. */
export function apiOrigin(env: Env = process.env): string | undefined {
  return env.AURAY_API_URL || env.AURAY_API_INTERNAL_ORIGIN || undefined;
}

/** Every runtime requires the configured NestJS API. */
export function assertApiConfigured(env: Env = process.env): void {
  if (!apiOrigin(env)) throw new Error("No API configured: set AURAY_API_URL (or AURAY_API_INTERNAL_ORIGIN).");
}
