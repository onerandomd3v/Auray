import assert from "node:assert/strict";
import test from "node:test";
import { RefundsPage } from "../../src/orders/refunds-page";
import type { RefundAdapter, RefundRecord } from "../../src/orders/refunds";
import { BareShell, deferred, testing } from "../support/interaction-test-setup";

const payment = {
  paymentAttemptId: "4f19eb47-e960-4af2-8928-6fd2f26b92fd", orderReference: "ARY-2026-00481",
  createdAt: "2026-11-17T10:30:00.000Z", paymentStatus: "succeeded", amountKobo: "2500000",
  eligible: true, canRetry: false, maxRefundAmountKobo: "2500000", currency: "NGN", refund: null,
} as const;
const refund: RefundRecord = { id: "ba049ef7-ac71-47a1-bd69-8a859db84f1e", paymentAttemptId: payment.paymentAttemptId, amountKobo: "2000000", currency: "NGN", status: "pending", requestedAt: "2026-11-19T10:00:00.000Z", updatedAt: "2026-11-19T10:00:00.000Z", failureCode: null };

test("refund review page exposes loading, retries failed reads, and appends the next backend cursor", async () => {
  const initial = deferred<Awaited<ReturnType<RefundAdapter["listRefundPayments"]>>>();
  let calls = 0;
  const cursors: Array<string | undefined> = [];
  const adapter: RefundAdapter = {
    async listRefundPayments(cursor) {
      calls += 1; cursors.push(cursor);
      if (calls === 1) return initial.promise;
      if (calls === 2) throw new Error("temporary read failure");
      if (cursor) return { data: [], nextCursor: null };
      return { data: [payment], nextCursor: "next-page-cursor" };
    },
    async listRefundHistory() { return { data: [], nextCursor: null }; },
    async createRefund() { return refund; }, async getRefund() { return refund; }, async reconcileRefund() { return refund; },
  };
  testing.render(<RefundsPage adapter={adapter} Shell={BareShell} />);
  assert.ok(testing.screen.getByRole("status"));
  assert.ok(testing.screen.getByText("Loading refund review"));
  initial.resolve({ data: [payment], nextCursor: "next-page-cursor" });
  await testing.screen.findByText("ARY-2026-00481");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load more payments" }));
  await testing.screen.findByText("More refund records could not be loaded");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Retry" }));
  await testing.screen.findByRole("button", { name: "Review refund" });
  assert.deepEqual(cursors, [undefined, "next-page-cursor", "next-page-cursor"]);
  assert.equal(calls, 3);
});

