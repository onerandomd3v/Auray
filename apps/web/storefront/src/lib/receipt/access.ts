import { ApiError } from "../api/errors";
import type { GuestOrder, StorefrontApi } from "../api/types";

/** Private links last 90 days from issue (absolute, not sliding). A reissued link replaces the old one. */
export const GUEST_LINK_DAYS = 90;

const REFERENCE = /^[A-Za-z0-9-]{1,40}$/;
const TOKEN = /^[\x21-\x7E]{32,512}$/;

export const isOrderReference = (value: unknown): value is string => typeof value === "string" && REFERENCE.test(value);
export const isGuestAccessToken = (value: unknown): value is string => typeof value === "string" && TOKEN.test(value);

/**
 * Reads the read-only token from a receipt link fragment (`#t=…`, see lib/checkout/receipt-link.ts).
 * Returns null for anything else, so a malformed link behaves like an invalid one.
 */
export function tokenFromFragment(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const value = new URLSearchParams(raw).get("t");
  return isGuestAccessToken(value) ? value : null;
}

export type GuestOrderLoad =
  | { status: "ok"; order: GuestOrder }
  /** Unknown, expired, revoked or replaced link. Deliberately indistinguishable (no order enumeration). */
  | { status: "link_invalid" }
  | { status: "rate_limited"; retryAfterSeconds: number | null }
  | { status: "unavailable" };

/** Reads one private order. Malformed input never reaches the API; every failure maps to a discreet state. */
export async function loadGuestOrder(api: StorefrontApi, reference: unknown, token: unknown): Promise<GuestOrderLoad> {
  if (!isOrderReference(reference) || !isGuestAccessToken(token)) return { status: "link_invalid" };
  try {
    const order = await api.getGuestOrder(reference, token);
    // Never show an order other than the one in the link.
    if (order.orderReference !== reference) return { status: "link_invalid" };
    return { status: "ok", order };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404 || error.status === 401 || error.status === 403) return { status: "link_invalid" };
      if (error.code === "RATE_LIMITED") return { status: "rate_limited", retryAfterSeconds: error.retryAfterSeconds };
    }
    return { status: "unavailable" };
  }
}
