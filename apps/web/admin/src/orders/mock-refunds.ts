import type { RefundAdapter, RefundRecord } from "./refunds";
import { mockRefundPayments } from "./mock-fixtures";
import type { RefundPaymentReview } from "./types";

const records = new Map<string, RefundRecord>();
let payments: RefundPaymentReview[] = mockRefundPayments.map((payment) => ({ ...payment }));
export const mockRefundAdapter: RefundAdapter = {
  async listRefundPayments() { return { data: payments, nextCursor: null }; },
  async createRefund(input) {
    const now = new Date().toISOString();
    const record: RefundRecord = { id: crypto.randomUUID(), paymentAttemptId: input.paymentAttemptId, amountKobo: input.amountKobo, currency: "NGN", status: "pending", requestedAt: now, updatedAt: now, failureCode: null,
      auditHistory: [{ id: crypto.randomUUID(), at: now, status: "requested", eventType: "refund.requested" }] };
    records.set(record.id, record);
    payments = payments.map((payment) => payment.paymentAttemptId === record.paymentAttemptId
      ? { ...payment, eligible: false, refund: { id: record.id, amountKobo: record.amountKobo, currency: record.currency, status: record.status, requestedAt: record.requestedAt }, auditHistory: record.auditHistory ?? [] }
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
