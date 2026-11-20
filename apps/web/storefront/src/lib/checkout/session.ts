/**
 * The in-progress payment, kept between "Place order", the Bachs hosted page and the return page.
 *
 * The payment session lives in an HttpOnly, SameSite=Lax cookie scoped to /checkout and expires with the
 * 24-hour payment token. The read-only receipt token has its own HttpOnly cookie scoped to /api/receipt and
 * expires after 90 days. Neither token is returned to browser JavaScript or included in action response bodies.
 */
export const CHECKOUT_COOKIE = "auray_checkout";
export const CHECKOUT_COOKIE_MAX_AGE = 24 * 60 * 60;
export const RECEIPT_COOKIE_PREFIX = "auray_receipt_";
export const RECEIPT_COOKIE_MAX_AGE = 90 * 24 * 60 * 60;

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

export function receiptCookieName(orderReference: string): string {
  if (!REFERENCE.test(orderReference)) throw new Error("Invalid receipt order reference");
  return `${RECEIPT_COOKIE_PREFIX}${orderReference}`;
}

export function receiptCookieTokenForReference(
  read: (name: string) => string | undefined,
  orderReference: unknown,
): string | undefined {
  if (typeof orderReference !== "string" || !REFERENCE.test(orderReference)) return undefined;
  return read(receiptCookieName(orderReference));
}

export function receiptCookieOptions(secure: boolean, orderReference: string, issuedAt?: number, now = Date.now()) {
  if (!REFERENCE.test(orderReference)) throw new Error("Invalid receipt order reference");
  const effectiveIssuedAt = issuedAt ?? now - CHECKOUT_COOKIE_MAX_AGE * 1000;
  const maxAge = Math.max(0, Math.floor((effectiveIssuedAt + RECEIPT_COOKIE_MAX_AGE * 1000 - now) / 1000));
  return {
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: `/api/receipt/${encodeURIComponent(orderReference)}`,
    maxAge,
  };
}

export function establishReceiptCookie(
  write: (name: string, value: string, options: ReturnType<typeof receiptCookieOptions>) => void,
  session: CheckoutSession,
  secure: boolean,
  issuedAt?: number,
  now = Date.now(),
): void {
  if (!REFERENCE.test(session.orderReference) || !TOKEN.test(session.guestAccessToken)) return;
  write(
    receiptCookieName(session.orderReference),
    session.guestAccessToken,
    receiptCookieOptions(secure, session.orderReference, issuedAt, now),
  );
}

export function establishReceiptCookieIfMissing(
  read: (name: string) => string | undefined,
  write: (name: string, value: string, options: ReturnType<typeof receiptCookieOptions>) => void,
  session: CheckoutSession,
  secure: boolean,
  now = Date.now(),
): boolean {
  if (!REFERENCE.test(session.orderReference) || !TOKEN.test(session.guestAccessToken)) return false;
  const name = receiptCookieName(session.orderReference);
  if (read(name) !== undefined) return false;
  establishReceiptCookie(write, session, secure, undefined, now);
  return true;
}
