import assert from "node:assert/strict";
import test from "node:test";
import { RefundReview } from "../../src/orders/refund-review";
import type { RefundAdapter, RefundRecord, RefundRequest } from "../../src/orders/refunds";
import type { RefundAuditPage, RefundPaymentReview } from "../../src/orders/types";
import { deferred, testing } from "../support/interaction-test-setup";

const paymentA: RefundPaymentReview = {
  paymentAttemptId: "4f19eb47-e960-4af2-8928-6fd2f26b92fd", orderReference: "ARY-2026-0001",
  createdAt: "2026-11-19T10:00:00.000Z", paymentStatus: "succeeded", amountKobo: "2500000", eligible: true,
  canRetry: false, maxRefundAmountKobo: "2500000", currency: "NGN", refund: null,
};
const paymentB: RefundPaymentReview = {
  ...paymentA, paymentAttemptId: "5a29eb47-e960-4af2-8928-6fd2f26b92fd", orderReference: "ARY-2026-0002",
};
const refundA: RefundRecord = {
  id: "ba049ef7-ac71-47a1-bd69-8a859db84f1e", paymentAttemptId: paymentA.paymentAttemptId,
  amountKobo: "2000000", currency: "NGN", status: "pending", requestedAt: "2026-11-19T10:00:00.000Z",
  updatedAt: "2026-11-19T10:00:00.000Z", failureCode: null, canRetry: false,
};
const refundB: RefundRecord = { ...refundA, id: "ca049ef7-ac71-47a1-bd69-8a859db84f1e", paymentAttemptId: paymentB.paymentAttemptId, status: "succeeded" };
const requestReview = (adapter: RefundAdapter, payments: readonly RefundPaymentReview[] = [paymentA]) =>
  testing.render(<RefundReview payments={payments} adapter={adapter} />);
const emptyHistory = async (): Promise<RefundAuditPage> => ({ data: [], nextCursor: null });

function adapter(overrides: Partial<RefundAdapter> = {}): RefundAdapter {
  return {
    async listRefundPayments() { return { data: [], nextCursor: null }; },
    async listRefundHistory() { return emptyHistory(); },
    async createRefund() { return refundA; },
    async getRefund(id) { return id === refundB.id ? refundB : refundA; },
    async reconcileRefund(id) { return id === refundB.id ? refundB : refundA; },
    ...overrides,
  };
}

test("refund review requires typed amount, respects the backend maximum, and requires explicit confirmation", async () => {
  const requests: RefundRequest[] = [];
  requestReview(adapter({ async createRefund(input) { requests.push(input); return refundA; } }));
  assert.ok(testing.screen.getByText("Maximum refund amount").parentElement?.textContent?.includes("₦25,000.00"));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review refund" }));
  testing.fireEvent.change(testing.screen.getByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "25000.01" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  assert.ok(testing.screen.getByRole("alert").textContent?.includes("above the maximum"));
  assert.equal(requests.length, 0);
  testing.fireEvent.change(testing.screen.getByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "20000" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  await testing.screen.findByText("The owner service returned the current refund status for this payment.");
  assert.equal(requests[0]?.paymentAttemptId, paymentA.paymentAttemptId);
  assert.equal(requests[0]?.amountKobo, "2000000");
  assert.equal(requests[0]?.confirmed, true);
  assert.equal("retryOfRefundId" in (requests[0] ?? {}), false);
});

test("refund results and audit pages stay scoped to each payment attempt when switching between payments", async () => {
  const historyCalls: Array<{ paymentAttemptId: string; cursor?: string }> = [];
  let createCount = 0;
  const review = adapter({
    async createRefund(input) { createCount += 1; return input.paymentAttemptId === paymentA.paymentAttemptId ? refundA : refundB; },
    async listRefundHistory(paymentAttemptId, cursor) {
      historyCalls.push({ paymentAttemptId, ...(cursor ? { cursor } : {}) });
      const event = paymentAttemptId === paymentA.paymentAttemptId
        ? { id: "event-a", refundRequestId: refundA.id, at: "2026-11-19T10:00:00.000Z", status: "requested", eventType: "refund.requested" }
        : { id: "event-b", refundRequestId: refundB.id, at: "2026-11-19T10:01:00.000Z", status: "succeeded", eventType: "refund.succeeded" };
      return { data: [event], nextCursor: null };
    },
  });
  requestReview(review, [paymentA, paymentB]);
  const cards = testing.screen.getAllByRole("article");
  const first = testing.within(cards[0]!);
  const second = testing.within(cards[1]!);

  testing.fireEvent.click(first.getByRole("button", { name: "Review refund" }));
  testing.fireEvent.change(await first.findByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "20000" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  await first.findByText("Pending");
  testing.fireEvent.click(second.getByRole("button", { name: "Review refund" }));
  testing.fireEvent.change(await second.findByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "10000" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  await second.findByText("Refund status");
  assert.ok(first.getByText("Pending"), "payment A keeps its own authoritative result after payment B is selected");
  assert.ok(second.getByText("Refund status").parentElement?.textContent?.includes("Succeeded"), "payment B displays its own authoritative result");
  assert.equal(createCount, 2);

  testing.fireEvent.click(first.getByRole("button", { name: "View refund audit history" }));
  await first.findByText(`Refund request ${refundA.id}`);
  assert.equal(second.queryByText(`Refund request ${refundA.id}`), null);
  testing.fireEvent.click(second.getByRole("button", { name: "View refund audit history" }));
  await second.findByText(`Refund request ${refundB.id}`);
  assert.equal(first.queryByText(`Refund request ${refundB.id}`), null);
  assert.deepEqual(historyCalls.map((call) => call.paymentAttemptId), [paymentA.paymentAttemptId, paymentB.paymentAttemptId]);
});

test("uncertain refund outcome locks the immutable submitted intent and retries with the same key and body", async () => {
  const requests: RefundRequest[] = [];
  const review = adapter({
    async createRefund(input) { requests.push(input); if (requests.length === 1) throw new Error("network interrupted"); return refundA; },
  });
  requestReview(review);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review refund" }));
  const amount = await testing.screen.findByLabelText(/^Amount to refund \(NGN\)/) as HTMLInputElement;
  const reason = await testing.screen.findByLabelText("Reason (optional)") as HTMLInputElement;
  testing.fireEvent.change(amount, { target: { value: "125.50" } });
  testing.fireEvent.change(reason, { target: { value: "Damaged item" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  await testing.screen.findByText("Refund request outcome is uncertain");
  assert.equal(amount.disabled, true);
  assert.equal(reason.disabled, true);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Cancel" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Resolve refund request" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Retry original request" }));
  await testing.screen.findByText("The owner service returned the current refund status for this payment.");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
});

test("failed and cancelled retries require backend permission and explicit confirmation with a new attempt identity", async () => {
  const previousFailed: RefundPaymentReview = { ...paymentA, eligible: true, canRetry: true, refund: { id: refundA.id, amountKobo: "12500", currency: "NGN", status: "failed", requestedAt: refundA.requestedAt } };
  const submitted: RefundRequest[] = [];
  requestReview(adapter({ async createRefund(input) { submitted.push(input); return { ...refundA, id: refundB.id, paymentAttemptId: paymentA.paymentAttemptId, status: "pending", canRetry: false }; } }), [previousFailed]);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Retry refund" }));
  assert.ok(testing.screen.getByText(new RegExp(`previous request ${refundA.id} is Failed`)));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm refund retry" }));
  await testing.screen.findByText("The owner service returned the current refund status for this payment.");
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0]?.retryOfRefundId, refundA.id);
  assert.notEqual(submitted[0]?.idempotencyKey, "");

  testing.cleanup();
  const cancelledPayment: RefundPaymentReview = { ...paymentB, eligible: true, canRetry: true, refund: { id: refundB.id, amountKobo: "10000", currency: "NGN", status: "cancelled", requestedAt: refundB.requestedAt } };
  const cancelledCalls: RefundRequest[] = [];
  requestReview(adapter({ async createRefund(input) { cancelledCalls.push(input); return { ...refundB, status: "pending" }; } }), [cancelledPayment]);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Retry refund" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm refund retry" }));
  await testing.screen.findByText("The owner service returned the current refund status for this payment.");
  assert.equal(cancelledCalls[0]?.retryOfRefundId, refundB.id);

  testing.cleanup();
  const notPermitted = { ...previousFailed, canRetry: false };
  requestReview(adapter(), [notPermitted]);
  assert.equal((testing.screen.getByRole("button", { name: "Refund recorded" }) as HTMLButtonElement).disabled, true);
});

test("duplicate submit protection and failed recovery keep one immutable intent", async () => {
  const pending = deferred<RefundRecord>();
  let calls = 0;
  const review = adapter({ createRefund() { calls += 1; return pending.promise; } });
  requestReview(review);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Review refund" }));
  testing.fireEvent.change(await testing.screen.findByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "100" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Working…" }));
  assert.equal(calls, 1);
  pending.resolve(refundA);
  await testing.screen.findByText("The owner service returned the current refund status for this payment.");
  assert.equal(calls, 1);
});

test("stale status refreshes cannot replace a newer authoritative create result", async () => {
  const refresh = deferred<RefundRecord>();
  const existingA: RefundPaymentReview = { ...paymentA, eligible: false, canRetry: false, refund: { id: refundA.id, amountKobo: refundA.amountKobo, currency: "NGN", status: "pending", requestedAt: refundA.requestedAt } };
  const review = adapter({ getRefund(id) { return id === refundA.id ? refresh.promise : Promise.resolve(refundB); }, async createRefund() { return { ...refundB, status: "succeeded" }; } });
  requestReview(review, [existingA, paymentB]);
  const cards = testing.screen.getAllByRole("article");
  testing.fireEvent.click(testing.within(cards[0]!).getByRole("button", { name: "Refresh refund status" }));
  testing.fireEvent.click(testing.within(cards[1]!).getByRole("button", { name: "Review refund" }));
  testing.fireEvent.change(testing.screen.getByLabelText(/^Amount to refund \(NGN\)/), { target: { value: "100" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Submit refund request" }));
  await testing.within(cards[1]!).findByText("Refund status");
  refresh.resolve({ ...refundA, paymentAttemptId: paymentA.paymentAttemptId, status: "pending" });
  assert.ok(await testing.within(cards[0]!).findByText("Pending"));
  assert.ok(testing.within(cards[1]!).getByText("Refund status").parentElement?.textContent?.includes("Succeeded"), "a stale refresh for A cannot overwrite B's create result");
});

test("audit history pagination is bounded per payment, deduplicates rows, and blocks duplicate page requests", async () => {
  const older = deferred<RefundAuditPage>();
  let historyCalls = 0;
  const firstEvent = { id: "event-1", refundRequestId: refundA.id, at: refundA.requestedAt, status: "requested", eventType: "refund.requested" };
  const review = adapter({ async listRefundHistory(paymentAttemptId, cursor) {
    assert.equal(paymentAttemptId, paymentA.paymentAttemptId);
    historyCalls += 1;
    if (!cursor) return { data: [firstEvent], nextCursor: "audit-cursor-1" };
    return older.promise;
  } });
  requestReview(review);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "View refund audit history" }));
  await testing.screen.findByText(`Refund request ${refundA.id}`);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load older refund events" }));
  const loadMore = testing.screen.getByRole("button", { name: "Loading…" });
  testing.fireEvent.click(loadMore);
  assert.equal(historyCalls, 2);
  older.resolve({ data: [firstEvent, { ...firstEvent, id: "event-2", eventType: "refund.pending" }], nextCursor: null });
  assert.ok(await testing.screen.findByText(/Refund Pending · Requested/));
  assert.equal(testing.screen.getAllByText(`Refund request ${refundA.id}`).length, 2);
});

test("ineligible payments and failed or cancelled results without backend retry permission cannot start another attempt", () => {
  requestReview(adapter(), [{ ...paymentA, eligible: false }]);
  assert.equal((testing.screen.getByRole("button", { name: "Not eligible" }) as HTMLButtonElement).disabled, true);
  testing.cleanup();
  requestReview(adapter(), [{ ...paymentA, eligible: true, canRetry: false, refund: { id: refundA.id, amountKobo: "10000", currency: "NGN", status: "failed", requestedAt: refundA.requestedAt } }]);
  assert.equal((testing.screen.getByRole("button", { name: "Refund recorded" }) as HTMLButtonElement).disabled, true);
});
