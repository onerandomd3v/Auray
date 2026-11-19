"use server";

import { api } from "../../../lib/api";
import { ApiError } from "../../../lib/api/errors";
import { refreshBag, type BagView } from "../../../lib/cart/refresh";

export type BagResult = { ok: true; bag: BagView } | { ok: false; message: string; retryAfterSeconds: number | null };

/**
 * Prices the bag on the server. The argument comes from the browser, so it is sanitised inside
 * `refreshBag`; only variant ids, product slugs and quantities are read from it, never prices.
 */
export async function loadBag(lines: unknown): Promise<BagResult> {
  try {
    return { ok: true, bag: await refreshBag(api(), lines) };
  } catch (error) {
    if (error instanceof ApiError && error.code === "RATE_LIMITED") {
      return { ok: false, message: "Too many requests just now. Please wait a moment and try again.", retryAfterSeconds: error.retryAfterSeconds };
    }
    return { ok: false, message: "We couldn't check your bag just now. Please try again.", retryAfterSeconds: null };
  }
}
