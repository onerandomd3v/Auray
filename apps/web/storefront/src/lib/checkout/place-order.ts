import { ApiError } from "../api/errors";
import type { Policy, StorefrontApi } from "../api/types";
import { sanitizeBag } from "../cart/bag";
import { fieldForPath, validateDetails, type DetailsErrors } from "./details";
import type { CheckoutSession } from "./session";
import { paymentState, type PaymentState } from "./payment-state";
import { receiptHref } from "./receipt-link";
import { isAssignedCountryCode } from "@auray/geography/countries";
import { hasSubdivisions } from "@auray/geography/subdivisions";
import { isDisplayablePolicy } from "../policy/bundle";

export type PlaceOrderInput = {
  lines: unknown;
  details: unknown;
  acceptedPolicyVersionId: unknown;
  policyAccepted: unknown;
  idempotencyKey: unknown;
};

export type PlaceOrderResult =
  /** Order created and Bachs returned a hosted checkout: send the browser there. Not proof of payment. */
  | { kind: "redirect"; url: string; orderReference: string }
  /** Order created, but the payment page is not ready yet. Retry with `resumePayment`. */
  | { kind: "payment_pending"; orderReference: string }
  /** The order already exists for this attempt; tokens are never replayed, so recovery is through support. */
  | { kind: "replay"; orderReference: string }
  /** The same attempt is still being created. Retry with the same key. */
  | { kind: "in_progress" }
  | { kind: "invalid"; errors: DetailsErrors }
  | { kind: "policy_changed"; policy: Policy | null }
  | { kind: "unavailable" }
  | { kind: "error"; message: string; retryAfterSeconds: number | null };

export type PaymentCheck =
  | { ok: true; state: PaymentState; orderReference: string; receiptHref: string | null }
  | { ok: false; reason: "no_session" | "not_found" | "error" };

export async function checkPayment(
  api: StorefrontApi,
  session: CheckoutSession,
  establishReceiptCredential: (session: CheckoutSession) => void,
): Promise<PaymentCheck> {
  try {
    const order = await api.getGuestOrder(session.orderReference, session.guestAccessToken);
    if (order.orderReference !== session.orderReference) return { ok: false, reason: "not_found" };
    const state = paymentState(order);
    if (state === "paid") establishReceiptCredential(session);
    return {
      ok: true,
      state,
      orderReference: order.orderReference,
      receiptHref: state === "paid" ? receiptHref(order.orderReference) : null,
    };
  } catch (error) {
    const notFound = error instanceof ApiError && error.code === "GUEST_ORDER_NOT_FOUND";
    return { ok: false, reason: notFound ? "not_found" : "error" };
  }
}

const KEY = /^[\x21-\x7E]{1,160}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates and places the order, then starts the Bachs payment on the server.
 * Everything from the browser is re-checked; only variant ids and quantities are sent, never prices.
 * `saveSession` receives the one-time tokens (to store in an HttpOnly cookie); they are never returned.
 */
export async function placeOrder(
  api: StorefrontApi,
  input: PlaceOrderInput,
  saveSession: (session: CheckoutSession) => void,
  isAllowedCheckoutUrl: (url: string) => boolean,
  clientIp?: string,
  customer?: { session?: string; bffKey?: string; bffKeyId?: string },
  clientIpProof?: Record<string, string>,
): Promise<PlaceOrderResult> {
  const items = sanitizeBag(input?.lines).map(({ variantId, quantity }) => ({ variantId, quantity }));
  if (items.length === 0) return { kind: "unavailable" };
  const country = input?.details && typeof input.details === "object" && "country" in input.details ? String(input.details.country) : "";
  const allowsEmptyState = isAssignedCountryCode(country) && !hasSubdivisions(country);
  const { details, errors } = validateDetails(input?.details, { requireState: !allowsEmptyState });
  if (input?.policyAccepted !== true) errors.policy = "Please read and accept the Legal and Policies collection to continue.";
  if (!details || errors.policy) return { kind: "invalid", errors };
  if (typeof input.acceptedPolicyVersionId !== "string" || !UUID.test(input.acceptedPolicyVersionId)) {
    return { kind: "policy_changed", policy: await loadDisplayablePolicy(api) };
  }
  if (typeof input.idempotencyKey !== "string" || !KEY.test(input.idempotencyKey)) {
    return { kind: "error", message: "Something went wrong preparing your order. Please try again.", retryAfterSeconds: null };
  }

  let created;
  try {
    created = await api.createCheckout(
      { items, customer: details, acceptedPolicyVersionId: input.acceptedPolicyVersionId, policyAccepted: true },
      input.idempotencyKey,
      { clientIp, customerSession: customer?.session, customerBffKey: customer?.bffKey, customerBffKeyId: customer?.bffKeyId, clientIpProof },
    );
  } catch (error) {
    return mapCheckoutError(api, error);
  }

  if (!("guestAccessToken" in created)) return { kind: "replay", orderReference: created.orderReference };

  saveSession({
    orderReference: created.orderReference,
    guestAccessToken: created.guestAccessToken,
    paymentInitiationToken: created.paymentInitiationToken,
  });
  return startPayment(api, created.orderReference, created.paymentInitiationToken, isAllowedCheckoutUrl);
}

/**
 * Starts or resumes the order's single payment attempt. Repeating it with the same token is safe by
 * contract: the API returns the existing hosted URL or the still-pending attempt.
 */
export async function startPayment(
  api: StorefrontApi,
  orderReference: string,
  paymentInitiationToken: string,
  isAllowedCheckoutUrl: (url: string) => boolean,
): Promise<Extract<PlaceOrderResult, { kind: "redirect" | "payment_pending" | "error" }>> {
  try {
    const payment = await api.initiatePayment(orderReference, paymentInitiationToken);
    if (payment.checkoutUrl && isAllowedCheckoutUrl(payment.checkoutUrl)) return { kind: "redirect", url: payment.checkoutUrl, orderReference };
    return { kind: "payment_pending", orderReference };
  } catch (error) {
    if (error instanceof ApiError && error.code === "RATE_LIMITED") {
      return { kind: "error", message: "Too many attempts just now. Please wait a moment and try again.", retryAfterSeconds: error.retryAfterSeconds };
    }
    // The order exists either way; an unavailable or ambiguous start stays pending and is retried, never re-created.
    return { kind: "payment_pending", orderReference };
  }
}

async function mapCheckoutError(api: StorefrontApi, error: unknown): Promise<PlaceOrderResult> {
  if (!(error instanceof ApiError)) {
    return { kind: "error", message: "We couldn't place your order just now. Please try again.", retryAfterSeconds: null };
  }
  switch (error.code) {
    case "VALIDATION_FAILED": {
      const errors: DetailsErrors = {};
      for (const f of error.fieldErrors) {
        const field = fieldForPath(f.path);
        if (field && !errors[field]) errors[field] = f.message ?? "Check this field.";
      }
      if (Object.keys(errors).length === 0) {
        return { kind: "error", message: "Some details couldn't be accepted. Please check them and try again.", retryAfterSeconds: null };
      }
      return { kind: "invalid", errors };
    }
    case "POLICY_VERSION_STALE":
      return { kind: "policy_changed", policy: await loadDisplayablePolicy(api) };
    case "AVAILABILITY_CHANGED":
      return { kind: "unavailable" };
    case "CHECKOUT_ALREADY_IN_PROGRESS":
      return { kind: "in_progress" };
    case "RATE_LIMITED":
      return { kind: "error", message: "Too many attempts just now. Please wait a moment and try again.", retryAfterSeconds: error.retryAfterSeconds };
    default:
      return { kind: "error", message: "We couldn't place your order just now. Please try again.", retryAfterSeconds: null };
  }
}

async function loadDisplayablePolicy(api: StorefrontApi): Promise<Policy | null> {
  try {
    const policy: unknown = await api.getCurrentPolicy();
    return isDisplayablePolicy(policy) ? policy : null;
  } catch {
    return null;
  }
}
