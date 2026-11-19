import { AdminHttpError, adminFetch, apiData } from "../client/admin-fetch";
import type { RefundAuditPage, RefundReviewPageData } from "./types";

export type RefundStatus = "requested" | "pending" | "ambiguous" | "succeeded" | "failed" | "cancelled";
export type RefundRecord = Readonly<{
  id: string;
  paymentAttemptId: string;
  amountKobo: string;
  currency: string;
  status: RefundStatus;
  requestedAt: string;
  updatedAt: string;
  failureCode: string | null;
  canRetry?: boolean;
}>;
export type RefundRequest = Readonly<{ paymentAttemptId: string; amountKobo: string; idempotencyKey: string; confirmed: true; reason?: string; retryOfRefundId?: string }>;

export interface RefundAdapter {
  listRefundPayments(cursor?: string): Promise<RefundReviewPageData>;
  listRefundHistory(paymentAttemptId: string, cursor?: string): Promise<RefundAuditPage>;
  createRefund(input: RefundRequest): Promise<RefundRecord>;
  getRefund(refundId: string): Promise<RefundRecord>;
  reconcileRefund(refundId: string): Promise<RefundRecord>;
}

export const apiRefundAdapter: RefundAdapter = {
  async listRefundPayments(cursor) {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    const suffix = params.size ? `?${params.toString()}` : "";
    return apiData<RefundReviewPageData>(await adminFetch(`/api/admin/refunds/review${suffix}`));
  },
  async listRefundHistory(paymentAttemptId, cursor) {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    const suffix = params.size ? `?${params.toString()}` : "";
    return apiData<RefundAuditPage>(await adminFetch(`/api/admin/refunds/review/${encodeURIComponent(paymentAttemptId)}/history${suffix}`));
  },
  async createRefund(input) { return apiData<RefundRecord>(await adminFetch("/api/admin/refunds", { method: "POST", body: JSON.stringify(input) })); },
  async getRefund(refundId) { return apiData<RefundRecord>(await adminFetch(`/api/admin/refunds/${encodeURIComponent(refundId)}`)); },
  async reconcileRefund(refundId) { return apiData<RefundRecord>(await adminFetch(`/api/admin/refunds/${encodeURIComponent(refundId)}/reconcile`, { method: "POST", body: "{}" })); },
};

export function refundErrorMessage(error: unknown): string {
  if (error instanceof AdminHttpError) {
    if (error.status === 409) return "The payment’s refund state changed. Refresh the order and review its latest refund history.";
    return error.message;
  }
  return "The refund request could not be completed. Check the latest refund status before trying again.";
}

export function koboToDisplay(kobo: string, currency: string): string {
  if (!/^[0-9]+$/.test(kobo)) return "Amount unavailable";
  const minor = BigInt(kobo);
  const whole = minor / 100n;
  const fraction = (minor % 100n).toString().padStart(2, "0");
  try { return new Intl.NumberFormat("en-NG", { style: "currency", currency, minimumFractionDigits: 2 }).format(Number(`${whole}.${fraction}`)); }
  catch { return `${currency} ${whole}.${fraction}`; }
}

export function amountInputToKobo(value: string): string | null {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const result = BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
  return result > 0n ? result.toString() : null;
}
