"use server";

import { isIP } from "node:net";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { api, mockApi, resolveApiMode } from "../../../lib/api";
import { MOCK_PAYMENT_PATH, type MockPaymentOutcome } from "../../../lib/api/mock/api";
import { paymentState, type PaymentState } from "../../../lib/checkout/payment-state";
import { placeOrder, startPayment, type PlaceOrderInput, type PlaceOrderResult } from "../../../lib/checkout/place-order";
import { receiptHref } from "../../../lib/checkout/receipt-link";
import { CHECKOUT_COOKIE, decodeSession, encodeSession, RECEIPT_COOKIE, receiptCookieOptions, sessionCookieOptions } from "../../../lib/checkout/session";

/** Only a secure hosted-payment URL is followed (plus the local stand-in in mock mode). */
function isAllowedCheckoutUrl(url: string): boolean {
  if (resolveApiMode() === "mock" && url === MOCK_PAYMENT_PATH) return true;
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
  return placeOrder(
    api(),
    input,
    (session) => {
      const secure = process.env.NODE_ENV === "production";
      jar.set(CHECKOUT_COOKIE, encodeSession(session), sessionCookieOptions(secure));
      jar.set(RECEIPT_COOKIE, session.guestAccessToken, receiptCookieOptions(secure));
    },
    isAllowedCheckoutUrl,
    edgeIp && isIP(edgeIp) !== 0 ? edgeIp : undefined,
  );
}

/** Resumes the existing payment attempt for the order in this browser (same token, so it never double-charges). */
export async function resumePaymentAction(): Promise<Extract<PlaceOrderResult, { kind: "redirect" | "payment_pending" | "error" }>> {
  const session = await readSession();
  if (!session) return { kind: "error", message: "We couldn't find your order in this browser. Please contact us with your order reference.", retryAfterSeconds: null };
  return startPayment(api(), session.orderReference, session.paymentInitiationToken, isAllowedCheckoutUrl);
}

export type PaymentCheck =
  | { ok: true; state: PaymentState; orderReference: string; receiptHref: string | null }
  | { ok: false; reason: "no_session" | "not_found" | "error" };

/** Reads the private order with the guest token from the cookie. Used for polling on the return page. */
export async function checkPaymentAction(): Promise<PaymentCheck> {
  const session = await readSession();
  if (!session) return { ok: false, reason: "no_session" };
  try {
    const order = await api().getGuestOrder(session.orderReference, session.guestAccessToken);
    const state = paymentState(order);
    return {
      ok: true,
      state,
      orderReference: order.orderReference,
      receiptHref: state === "paid" ? receiptHref(order.orderReference) : null,
    };
  } catch (error) {
    const notFound = error instanceof Error && "code" in error && (error as { code: string }).code === "GUEST_ORDER_NOT_FOUND";
    return { ok: false, reason: notFound ? "not_found" : "error" };
  }
}

/** Mock mode only: the stand-in Bachs page settles the payment, then returns like Bachs would. */
export async function mockPayAction(formData: FormData): Promise<void> {
  const mock = mockApi();
  const session = await readSession();
  const outcome = formData.get("outcome");
  if (!mock || !session || typeof outcome !== "string" || !["succeeded", "failed", "cancelled", "delayed"].includes(outcome)) {
    redirect("/checkout/return");
  }
  await mock.mockSettlePayment(session.orderReference, session.paymentInitiationToken, outcome as MockPaymentOutcome);
  // Bachs-style query parameters claiming success: the return page deliberately ignores them.
  redirect("/checkout/return?status=success");
}
