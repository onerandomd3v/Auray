/**
 * Storefront data access. Server components call `api()`; it uses the live NestJS API when an API origin
 * is configured (AURAY_API_URL or AURAY_API_INTERNAL_ORIGIN), and the in-memory mock otherwise in development.
 * Production requires the live API and never permits mock commerce (see ./config.ts and ./mock/api.ts).
 */
import { apiOrigin, assertApiConfigured, resolveApiMode } from "./config";
import { createLiveApi } from "./http";
import { createMockApi, type MockStorefrontApi } from "./mock/api";
import { resolveMockImage } from "./mock/images";
import type { StorefrontApi } from "./types";

let instance: StorefrontApi | null = null;

export function api(): StorefrontApi {
  if (instance) return instance;
  assertApiConfigured();
  if (resolveApiMode() === "live") {
    const url = apiOrigin();
    if (!url) throw new Error("AURAY_API_MODE=live requires AURAY_API_INTERNAL_ORIGIN or AURAY_API_URL");
    instance = createLiveApi(url);
  } else {
    instance = createMockApi({ resolveImage: resolveMockImage, latencyMs: Number(process.env.AURAY_MOCK_LATENCY_MS ?? 0) });
  }
  return instance;
}

/** The mock API, for development-only stand-ins (the mock Bachs page). Null in live mode. */
export function mockApi(): MockStorefrontApi | null {
  if (resolveApiMode() === "live") return null;
  return api() as MockStorefrontApi;
}

export { apiOrigin, resolveApiMode, type ApiMode } from "./config";
export { ApiError, errorMessage } from "./errors";
export type * from "./types";
