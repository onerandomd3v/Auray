/**
 * The in-progress payment, kept between "Place order", the Bachs hosted page and the return page.
 *
 * It lives in an HttpOnly, SameSite=Lax cookie scoped to /checkout, so the one-time tokens never reach
 * browser JavaScript, analytics, URLs or referrers. Lax still sends it on the top-level navigation back from
 * Bachs. It expires with the 24-hour payment token. The guest (read) token is shown to the customer only as a
 * private receipt link fragment once the order is confirmed.
 */
export const CHECKOUT_COOKIE = "auray_checkout";
export const CHECKOUT_COOKIE_MAX_AGE = 24 * 60 * 60;

export type CheckoutSession = { orderReference: string; guestAccessToken: string; paymentInitiationToken: string };

const REFERENCE = /^[A-Za-z0-9-]{1,40}$/;
const TOKEN = /^[\x21-\x7E]{32,512}$/;

export function encodeSession(session: CheckoutSession): string {
  return Buffer.from(JSON.stringify(session)).toString("base64url");
}

/** Returns null for anything malformed: a tampered cookie is treated as no session. */
export function decodeSession(value: string | undefined): CheckoutSession | null {
  if (!value || value.length > 2048) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    const { orderReference, guestAccessToken, paymentInitiationToken } = parsed;
    if (typeof orderReference !== "string" || !REFERENCE.test(orderReference)) return null;
    if (typeof guestAccessToken !== "string" || !TOKEN.test(guestAccessToken)) return null;
    if (typeof paymentInitiationToken !== "string" || !TOKEN.test(paymentInitiationToken)) return null;
    return { orderReference, guestAccessToken, paymentInitiationToken };
  } catch {
    return null;
  }
}

export function sessionCookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/checkout", maxAge: CHECKOUT_COOKIE_MAX_AGE };
}
