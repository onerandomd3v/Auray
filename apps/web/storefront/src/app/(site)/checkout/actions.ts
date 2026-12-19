"use server";

import { isIP } from "node:net";
import { cookies, headers } from "next/headers";
import { api } from "../../../lib/api";
import { placeOrder, startPayment, checkPayment, type PaymentCheck, type PlaceOrderInput, type PlaceOrderResult } from "../../../lib/checkout/place-order";
import { CHECKOUT_COOKIE, decodeSession, encodeSession, establishReceiptCookie, establishReceiptCookieIfMissing, sessionCookieOptions } from "../../../lib/checkout/session";

const CUSTOMER_SESSION_COOKIE = "__Host-customer-session";

export type { PaymentCheck } from "../../../lib/checkout/place-order";

/** Only a secure hosted-payment URL is followed. */
function isAllowedCheckoutUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

async function readSession() {
  return decodeSession((await cookies()).get(CHECKOUT_COOKIE)?.value);
}

/** Places the order and starts payment. Tokens go into the HttpOnly cookie and are never returned. */
export async function placeOrderAction(input: PlaceOrderInput): Promise<PlaceOrderResult> {
  const jar = await cookies();
  // Cloudflare sets CF-Connecting-IP to the shopper's address at the edge; forward it so the API can
  // rate-limit checkout per shopper. Anything that is not a plain IP address is dropped.
  const edgeIp = (await headers()).get("cf-connecting-ip")?.trim();
  const issuedAt = Date.now();
  return placeOrder(
    api(),
    input,
    (session) => {
      const secure = process.env.NODE_ENV === "production";
      jar.set(CHECKOUT_COOKIE, encodeSession(session), sessionCookieOptions(secure));
      establishReceiptCookie((name, value, options) => jar.set(name, value, options), session, secure, issuedAt);
    },
    isAllowedCheckoutUrl,
    edgeIp && isIP(edgeIp) !== 0 ? edgeIp : undefined,
    {
      session: jar.get(CUSTOMER_SESSION_COOKIE)?.value,
      bffKey: process.env.CUSTOMER_AUTH_BFF_KEY,
      bffKeyId: process.env.CUSTOMER_AUTH_BFF_KEY_ID,
    },
  );
}

/** Resumes the existing payment attempt for the order in this browser (same token, so it never double-charges). */
export async function resumePaymentAction(): Promise<Extract<PlaceOrderResult, { kind: "redirect" | "payment_pending" | "error" }>> {
  const session = await readSession();
  if (!session) return { kind: "error", message: "We couldn't find your order in this browser. Please contact us with your order reference.", retryAfterSeconds: null };
  return startPayment(api(), session.orderReference, session.paymentInitiationToken, isAllowedCheckoutUrl);
}

/** Reads the private order with the guest token from the cookie. Used for polling on the return page. */
export async function checkPaymentAction(): Promise<PaymentCheck> {
  const session = await readSession();
  if (!session) return { ok: false, reason: "no_session" };
  const jar = await cookies();
  return checkPayment(api(), session, (validatedSession) =>
    establishReceiptCookieIfMissing(
      (name) => jar.get(name)?.value,
      (name, value, options) => jar.set(name, value, options),
      validatedSession,
      process.env.NODE_ENV === "production",
    ),
  );
}
