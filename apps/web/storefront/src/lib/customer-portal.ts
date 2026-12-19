import type { FulfilmentStatus, OrderStatus, PaymentStatus } from "../components/ui/status";

export const CUSTOMER_PAGE_SIZE = 20;

export type CustomerPaymentStatus = Exclude<PaymentStatus, "created" | "succeeded"> | "paid";
export type CustomerVerificationResponse = { authenticated: true; expiresAt: string };
export type CustomerChallengeResponse = { accepted: true; challengeId: string; retryAfterSeconds: 60 };
export type CustomerOrderSummary = {
  reference: string;
  createdAt: string;
  orderStatus: OrderStatus;
  fulfilmentStatus: FulfilmentStatus;
  itemCount: number;
  productTotal: { amountKobo: string; currency: "NGN" };
  productPayment: { status: CustomerPaymentStatus };
  productSummary: Array<{ name: string; quantity: number }>;
  deliveryEstimate: string | null;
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
export type CustomerOrder = Omit<CustomerOrderSummaryBase, "productSummary"> & { items: CustomerOrderItem[] };
export type CustomerOrderListResponse = { items: CustomerOrderSummary[]; nextCursor: string | null };
export type CustomerOrderDetailResponse = { data: CustomerOrder };
export type CustomerSession = { authenticated: true; email: string; expiresAt: string };

export function isCustomerOrderReference(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,40}$/.test(value);
}

export function customerDeliveryEstimateLabel(status: CustomerPaymentStatus, estimate: string | null): string {
  if (status !== "paid") return "An estimate is available after product payment is confirmed.";
  return estimate ?? "Delivery timing will be confirmed by support.";
}

export function formatNgnKobo(amountKobo: string): string {
  if (!/^(0|[1-9][0-9]*)$/.test(amountKobo)) return "Amount unavailable";
  const value = BigInt(amountKobo);
  const naira = value / 100n;
  const kobo = String(value % 100n).padStart(2, "0");
  return `${new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(naira)}.${kobo}`;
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
  let payload: unknown;
  try { payload = response.status === 204 ? undefined : await response.json(); } catch { payload = undefined; }
  if (!response.ok) {
    const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
    const error = typeof root.error === "object" && root.error !== null ? root.error as Record<string, unknown> : {};
    return { ok: false, response, code: typeof error.code === "string" ? error.code : "CUSTOMER_AUTH_UNAVAILABLE" };
  }
  return { ok: true, data: payload as T, response };
}

export function csrfToken(): string | null {
  const match = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("__Host-customer-csrf="));
  return match ? decodeURIComponent(match.slice("__Host-customer-csrf=".length)) : null;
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
