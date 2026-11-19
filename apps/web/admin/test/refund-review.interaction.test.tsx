import assert from "node:assert/strict";
import test from "node:test";
import { RefundReview } from "../src/orders/refund-review";
import type { RefundAdapter, RefundRecord, RefundRequest } from "../src/orders/refunds";
import type { RefundPaymentReview } from "../src/orders/types";
import { deferred, testing } from "./interaction-test-setup";

const payment: RefundPaymentReview = {
  paymentAttemptId: "4f19eb47-e960-4af2-8928-6fd2f26b92fd", orderReference: "ARY-2026-0001",
  createdAt: "2026-11-19T10:00:00.000Z", paymentStatus: "succeeded", amountKobo: "2500000", eligible: true,
  maxRefundAmountKobo: "2500000", currency: "NGN", auditHistory: [],
};
const refund: RefundRecord = {
  id: "ba049ef7-ac71-47a1-bd69-8a859db84f1e", paymentAttemptId: payment.paymentAttemptId,
  amountKobo: "2000000", currency: "NGN", status: "pending", requestedAt: "2026-11-19T10:00:00.000Z",
  updatedAt: "2026-11-19T10:00:00.000Z", failureCode: null,
  auditHistory: [{ id: "event-1", at: "2026-11-19T10:00:00.000Z", status: "requested", eventType: "refund.requested" }],
};

function renderReview(adapter: RefundAdapter, payments: readonly RefundPaymentReview[] = [payment]) {
  return testing.render(<RefundReview payments={payments} adapter={adapter} />);
}

test("refund review requires typed amount, respects backend maximum, and shows authoritative status and audit history", async () => {
  let calls = 0;
  let request: RefundRequest | undefined;
  const adapter: RefundAdapter = {
    async listRefundPayments() { return { data: [payment], nextCursor: null }; },
    async createRefund(input) { calls += 1; request = input; return refund; },
    async getRefund() { return refund; }, async reconcileRefund() { return refund; },
  };
  renderReview(adapter);
  assert.ok(testing.screen.getByText("Maximum refund amount").parentElement?.textContent?.includes("₦25,000.00"));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review refund" }));
  testing.fireEvent.change(testing.screen.getByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "25000.01" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  assert.equal(calls, 0);
  assert.ok(testing.screen.getByRole("alert").textContent?.includes("above the maximum"));
  testing.fireEvent.change(testing.screen.getByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "20000" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  await testing.screen.findByText("Refund request recorded. The status below is from the owner service.");
  assert.equal(calls, 1);
  assert.equal(request?.amountKobo, "2000000");
  assert.equal(request?.confirmed, true);
  assert.equal(request?.paymentAttemptId, payment.paymentAttemptId);
  assert.ok(testing.screen.getByText("Pending"));
  assert.ok(testing.screen.getByText("Refund Requested · Requested"));
});

test("refund submission prevents duplicate requests while awaiting the owner service", async () => {
  const pending = deferred<RefundRecord>();
  let calls = 0;
  const adapter: RefundAdapter = {
    async listRefundPayments() { return { data: [payment], nextCursor: null }; },
    createRefund() { calls += 1; return pending.promise; }, async getRefund() { return refund; }, async reconcileRefund() { return refund; },
  };
  renderReview(adapter);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review refund" }));
  testing.fireEvent.change(testing.screen.getByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "100" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Working…" }));
  assert.equal(calls, 1);
  pending.resolve(refund);
  await testing.screen.findByText("Refund request recorded. The status below is from the owner service.");
  assert.equal(calls, 1);
});

test("failed refund retains the entered amount and reuses its idempotency key for recovery", async () => {
  const requests: RefundRequest[] = [];
  const adapter: RefundAdapter = {
    async listRefundPayments() { return { data: [payment], nextCursor: null }; },
    async createRefund(input) { requests.push(input); if (requests.length === 1) throw new Error("network interrupted"); return refund; },
    async getRefund() { return refund; }, async reconcileRefund() { return refund; },
  };
  renderReview(adapter);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review refund" }));
  const amountField = testing.screen.getByLabelText(/^Amount to refund \(NGN\)/) as HTMLInputElement;
  testing.fireEvent.change(amountField, { target: { value: "125.50" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  const failureAlert = await testing.screen.findByRole("alert");
  assert.ok(failureAlert.textContent?.includes("Check the latest status before trying again"));
  assert.equal((testing.screen.getByLabelText(/^Amount to refund \(NGN\)/) as HTMLInputElement).value, "125.50");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  await testing.screen.findByText("Refund request recorded. The status below is from the owner service.");
  assert.equal(requests.length, 2);
  assert.equal(requests[0]?.idempotencyKey, requests[1]?.idempotencyKey);
});

test("ineligible payments cannot start a refund", () => {
  const adapter: RefundAdapter = { async listRefundPayments() { return { data: [], nextCursor: null }; }, async createRefund() { throw new Error("must not run"); }, async getRefund() { return refund; }, async reconcileRefund() { return refund; } };
  renderReview(adapter, [{ ...payment, eligible: false }]);
  assert.equal((testing.screen.getByRole("button", { name: "Not eligible" }) as HTMLButtonElement).disabled, true);
});

for (const status of ["succeeded", "failed"] as const) {
  test(`refund review shows the authoritative ${status} state and prevents another request`, async () => {
    let calls = 0;
    const adapter: RefundAdapter = {
      async listRefundPayments() { return { data: [payment], nextCursor: null }; },
      async createRefund() { calls += 1; return { ...refund, status }; },
      async getRefund() { return { ...refund, status }; }, async reconcileRefund() { return { ...refund, status }; },
    };
    renderReview(adapter);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review refund" }));
    testing.fireEvent.change(testing.screen.getByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "20000" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
    await testing.screen.findByRole("button", { name: "Refund recorded" });
    assert.ok(testing.screen.getAllByText(status === "succeeded" ? "Succeeded" : "Failed").length >= 1);
    assert.equal(calls, 1);
  });
}
