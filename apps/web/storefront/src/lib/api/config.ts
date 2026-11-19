export type ApiMode = "live" | "mock";

/**
 * Live when AURAY_API_URL is set (or AURAY_API_MODE=live); mock otherwise.
 * AURAY_API_MODE=mock forces the mock even when a URL is configured.
 */
export function resolveApiMode(env: Record<string, string | undefined> = process.env): ApiMode {
  if (env.AURAY_API_MODE === "mock") return "mock";
  if (env.AURAY_API_MODE === "live" || env.AURAY_API_URL) return "live";
  return "mock";
}
