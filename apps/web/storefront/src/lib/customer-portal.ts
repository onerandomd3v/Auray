import type { FulfilmentStatus, OrderStatus, PaymentStatus } from "../components/ui/status";

export const CUSTOMER_PAGE_SIZE = 20;

export type CustomerPaymentStatus = Exclude<PaymentStatus, "created" | "succeeded"> | "paid";
export type CustomerVerificationResponse = { authenticated: true; expiresAt: string; sessionBinding: string };
export type CustomerChallengeResponse = { accepted: true; challengeId: string; retryAfterSeconds: 60 };
export type CustomerOrderSummary = {
  reference: string;
  createdAt: string;
  orderStatus: OrderStatus;
  fulfilmentStatus: FulfilmentStatus;
  itemCount: number;
  productTotal: { amountKobo: string; currency: "NGN" };
  productPayment: { status: CustomerPaymentStatus };
  originalPayment?: { amountKobo: string; currency: "NGN" } | null;
  refund?: CustomerRefundProjection;
  productSummary?: Array<{ name: string; quantity: number }>;
  deliveryEstimate?: string | null;
};
export type CustomerRefundProjection = {
  status: "not_refunded" | "pending" | "confirming" | "not_completed" | "partially_refunded" | "refunded" | "manual_support";
  amountConfirmedKobo: string;
  estimatedArrival: "5–7 working days" | null;
  request: null | { status: "pending" | "confirming" | "not_completed"; amountRequestedKobo: string | null };
};
export type CustomerOrderItem = {
  name: string;
  sku: string;
  size: string;
  color: string;
  quantity: number;
  unitPrice: { amountKobo: string; currency: "NGN" };
  lineTotal: { amountKobo: string; currency: "NGN" };
};
export type CustomerOrderSummaryBase = Omit<CustomerOrderSummary, "itemCount" | "productSummary"> & {
  itemCount?: number;
  productSummary?: CustomerOrderSummary["productSummary"];
};
export type CustomerOrder = Omit<CustomerOrderSummaryBase, "productSummary" | "deliveryEstimate"> & { deliveryEstimate: string | null; items: CustomerOrderItem[] };
export type CustomerOrderListResponse = { items: CustomerOrderSummary[]; nextCursor: string | null };
export type CustomerOrderDetailResponse = { data: CustomerOrder };
export type CustomerSession = { authenticated: true; email: string; expiresAt: string; sessionBinding: string };
export type CustomerSessionSnapshot = CustomerSession & { csrfToken: string };

export const CUSTOMER_SESSION_BINDING_HEADER = "x-customer-session-binding";
export const CUSTOMER_SESSION_CHANGED = "CUSTOMER_SESSION_CHANGED";

export class CustomerSessionChangedError extends Error {
  constructor() { super("Your sign-in changed. Please check your account and try again."); this.name = "CustomerSessionChangedError"; }
}

export function isCustomerOrderReference(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,40}$/.test(value);
}

export function customerDeliveryEstimateLabel(status: CustomerPaymentStatus, estimate: string | null | undefined): string {
  if (estimate === undefined) return "Delivery estimate unavailable from this version. View order details for an estimate.";
  if (status !== "paid") return "An estimate is available after product payment is confirmed.";
  return estimate ?? "Delivery timing will be confirmed by support.";
}

export function customerRefundStatusLabel(status: string): string {
  switch (status) {
    case "pending": return "Refund pending";
    case "confirming": return "Confirming refund status";
    case "not_completed": return "Refund not completed";
    case "partially_refunded": return "Partially refunded";
    case "refunded": return "Refund sent by the payment provider";
    default: return "No refund issued";
  }
}

export function formatNgnKobo(amountKobo: string): string {
  if (!/^(0|[1-9][0-9]*)$/.test(amountKobo)) return "Amount unavailable";
  const value = BigInt(amountKobo);
  const naira = value / 100n;
  const kobo = String(value % 100n).padStart(2, "0");
  return `${new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(naira)}.${kobo}`;
}

export function orderSupportLinks(reference: string, supportEmail: string | null, whatsappUrl: string | null) {
  const order = encodeURIComponent(reference);
  let whatsapp: string | null = null;
  if (whatsappUrl) {
    try {
      const configured = new URL(whatsappUrl);
      const phone = configured.searchParams.get("phone") ?? (configured.hostname === "wa.me" ? configured.pathname.slice(1) : "");
      if (/^[1-9]\d{7,14}$/.test(phone)) {
        whatsapp = `https://wa.me/${phone}?text=${encodeURIComponent(`Hello, I need help with Auray order ${reference}.`)}`;
      }
    } catch { /* Invalid support settings are omitted. */ }
  }
  return {
    email: supportEmail ? `mailto:${encodeURIComponent(supportEmail)}?subject=${encodeURIComponent(`Help with Auray order ${reference}`)}` : null,
    whatsapp,
    supportPage: `/support?order=${order}`,
  };
}

export function formatCustomerDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: "Africa/Lagos" }).format(date);
}

export function safeCustomerDestination(candidate: string | null | undefined): string {
  if (!candidate || candidate.startsWith("//") || candidate.includes("\\") || /[%?#]/.test(candidate)) return "/orders";
  if (candidate === "/orders") return candidate;
  const match = /^\/(orders|receipt)\/([A-Za-z0-9-]{1,40})$/.exec(candidate);
  return match ? candidate : "/orders";
}

export function customerStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    pending: "Awaiting confirmation", paid: "Paid", partially_refunded: "Partially refunded", refund_pending: "Refund pending",
    refunded: "Refunded", failed: "Payment failed", cancelled: "Cancelled", disputed: "Under review", underpaid: "Payment under review",
    on_hold: "On hold", pending_payment: "Awaiting payment", unfulfilled: "Not yet prepared", processing: "Preparing order",
    dispatched: "Dispatched", delivered: "Delivered", returned: "Returned",
  };
  return labels[status] ?? "Status unavailable";
}

export async function customerRequest<T>(path: string, init: RequestInit = {}): Promise<{ ok: true; data: T; response: Response } | { ok: false; response: Response; code: string }> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", headers: { accept: "application/json", ...init.headers } });
  } catch {
    throw new Error("The request could not be completed. Check your connection and try again.");
  }
  const method = (init.method ?? "GET").toUpperCase();
  if (response.status === 204) {
    const allowsNoContent = method === "DELETE" && path === "/api/customer/auth/session"
      || method === "POST" && /^\/api\/receipt\/[A-Za-z0-9-]{1,40}\/claim$/.test(path);
    if (!allowsNoContent) throw new Error("The server response could not be read. Please try again.");
    return { ok: true, data: undefined as T, response };
  }
  let payload: unknown;
  try { payload = await response.json(); } catch {
    if (response.ok) throw new Error("The server response could not be read. Please try again.");
    payload = undefined;
  }
  if (!response.ok) {
    const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
    const error = typeof root.error === "object" && root.error !== null ? root.error as Record<string, unknown> : {};
    return { ok: false, response, code: typeof error.code === "string" ? error.code : "CUSTOMER_AUTH_UNAVAILABLE" };
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error("The server response could not be read. Please try again.");
  return { ok: true, data: payload as T, response };
}

export function csrfToken(): string | null {
  const match = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("__Host-customer-csrf="));
  return match ? decodeURIComponent(match.slice("__Host-customer-csrf=".length)) : null;
}

export async function customerSessionRequest(expectedBinding?: string): Promise<{ ok: true; data: CustomerSessionSnapshot; response: Response } | { ok: false; response: Response; code: string }> {
  const csrfSnapshot = csrfToken();
  const result = await customerRequest<CustomerSession>("/api/customer/auth/session", {
    headers: expectedBinding ? { [CUSTOMER_SESSION_BINDING_HEADER]: expectedBinding } : {},
  });
  if (csrfToken() !== csrfSnapshot) throw new CustomerSessionChangedError();
  if (!result.ok) return result;
  if (result.data.authenticated !== true || typeof result.data.email !== "string" || typeof result.data.expiresAt !== "string"
    || typeof result.data.sessionBinding !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(result.data.sessionBinding)) {
    throw new Error("The server response could not be read. Please try again.");
  }
  if (!csrfSnapshot || csrfToken() !== csrfSnapshot || expectedBinding && result.data.sessionBinding !== expectedBinding) throw new CustomerSessionChangedError();
  return { ok: true, data: { ...result.data, csrfToken: csrfSnapshot }, response: result.response };
}

export function customerSessionIsCurrent(session: CustomerSessionSnapshot): boolean {
  return csrfToken() === session.csrfToken;
}

export function customerSessionHeaders(session: CustomerSessionSnapshot, extra: Record<string, string> = {}): Record<string, string> {
  return { [CUSTOMER_SESSION_BINDING_HEADER]: session.sessionBinding, ...extra };
}

export function clearCustomerCsrfIfMatches(expected: string): void {
  if (csrfToken() !== expected) return;
  document.cookie = "__Host-customer-csrf=; Path=/; Max-Age=0; Secure; SameSite=Strict";
}

export function friendlyCustomerError(code: string, response?: Response): string {
  if (code === "RATE_LIMITED") {
    const seconds = Number(response?.headers.get("retry-after"));
    return Number.isInteger(seconds) && seconds > 0 ? `Please wait ${seconds} seconds before trying again.` : "Too many requests. Please wait a moment and try again.";
  }
  if (code === "CUSTOMER_AUTH_REQUIRED" || code === "CUSTOMER_AUTH_INVALID") return "That code is invalid or has expired. Request a new code and try again.";
  if (code === "CUSTOMER_ORDER_NOT_FOUND") return "This order is not available to this account, or its receipt proof has expired.";
  return "We couldn't complete that request just now. Please try again.";
}
