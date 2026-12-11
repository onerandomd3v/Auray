import type { RefundAdapter, RefundRecord } from "../../../src/orders/refunds";
import { mockRefundPayments } from "./mock-fixtures";
import type { RefundAuditEvent, RefundPaymentReview } from "../../../src/orders/types";

const records = new Map<string, RefundRecord>();
const audit = new Map<string, RefundAuditEvent[]>();
let payments: RefundPaymentReview[] = mockRefundPayments.map((payment) => ({ ...payment }));
export const mockRefundAdapter: RefundAdapter = {
  async listRefundPayments() { return { data: payments, nextCursor: null }; },
  async listRefundHistory(paymentAttemptId, cursor) {
    const events = audit.get(paymentAttemptId) ?? [];
    const offset = cursor ? Number(cursor) : 0;
    const data = events.slice(offset, offset + 50);
    const next = offset + data.length;
    return { data, nextCursor: next < events.length ? String(next) : null };
  },
  async createRefund(input) {
    const now = new Date().toISOString();
    const record: RefundRecord = { id: crypto.randomUUID(), paymentAttemptId: input.paymentAttemptId, amountKobo: input.amountKobo, currency: "NGN", status: "pending", requestedAt: now, updatedAt: now, failureCode: null, canRetry: false };
    records.set(record.id, record);
    audit.set(input.paymentAttemptId, [...(audit.get(input.paymentAttemptId) ?? []), { id: crypto.randomUUID(), refundRequestId: record.id, at: now, status: "requested", eventType: "refund.requested" }]);
    payments = payments.map((payment) => payment.paymentAttemptId === record.paymentAttemptId
      ? { ...payment, eligible: false, canRetry: false, refund: { id: record.id, amountKobo: record.amountKobo, currency: record.currency, status: record.status, requestedAt: record.requestedAt } }
      : payment);
    return record;
  },
  async getRefund(refundId) {
    const record = records.get(refundId);
    if (!record) throw new Error("Preview refund was not found.");
    return record;
  },
  async reconcileRefund(refundId) { return this.getRefund(refundId); },
};
