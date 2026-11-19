import type { RefundAdapter, RefundRecord } from "./refunds";

const records = new Map<string, RefundRecord>();
export const mockRefundAdapter: RefundAdapter = {
  async createRefund(input) {
    const now = new Date().toISOString();
    const record: RefundRecord = { id: crypto.randomUUID(), paymentAttemptId: input.paymentAttemptId, amountKobo: input.amountKobo, currency: "NGN", status: "pending", requestedAt: now, updatedAt: now, failureCode: null,
      auditHistory: [{ id: crypto.randomUUID(), at: now, status: "requested", eventType: "refund.requested" }] };
    records.set(record.id, record);
    return record;
  },
  async getRefund(refundId) {
    const record = records.get(refundId);
    if (!record) throw new Error("Preview refund was not found.");
    return record;
  },
  async reconcileRefund(refundId) { return this.getRefund(refundId); },
};
