/** Storefront data access. Every runtime uses the configured NestJS API. */
import { apiOrigin, assertApiConfigured } from "./config";
import { createLiveApi } from "./http";
import type { StorefrontApi } from "./types";

let instance: StorefrontApi | null = null;

export function api(): StorefrontApi {
  if (instance) return instance;
  assertApiConfigured();
  const url = apiOrigin();
  if (!url) throw new Error("No API configured: set AURAY_API_URL (or AURAY_API_INTERNAL_ORIGIN).");
  instance = createLiveApi(url);
  return instance;
}

export { apiOrigin } from "./config";
export { ApiError, errorMessage } from "./errors";
export type * from "./types";
