import type { OrderRecord, RefundPaymentReview } from "../../../src/orders/types";

const deliveryAddress = { line1: "14 Sample Street", line2: null, city: "Lagos", state: "Lagos", postalCode: null, country: "NG" } as const;
const item = { productName: "Linen Set", sku: "LINEN-OLIVE-M", size: "M", color: "Olive", quantity: 2, unitPriceKobo: 1250000, lineTotalKobo: 2500000 } as const;

export const mockOrders: OrderRecord[] = [
  { orderReference: "ARY-2026-00481", createdAt: "2026-11-17T10:30:00.000Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "processing", deliveryPaymentStatus: "unpaid", items: [item], productTotalKobo: 2500000, customer: { name: "Ada Sample", email: "ada@example.test", phone: "+2348012345001" }, deliveryAddress, acceptedPolicyVersionId: "policy-sample-v2", history: [{ id: "evt-481-1", at: "2026-11-17T10:30:00.000Z", kind: "order_created", summary: "Order created" }, { id: "evt-481-2", at: "2026-11-17T10:32:00.000Z", kind: "payment_updated", summary: "Product payment confirmed" }] },
  { orderReference: "ARY-2026-00480", createdAt: "2026-11-16T09:10:00.000Z", orderStatus: "pending", productPaymentStatus: "pending", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "not_quoted", items: [item], productTotalKobo: 2500000, customer: { name: "Kola Sample", email: "kola@example.test", phone: "+2348012345002" }, deliveryAddress, acceptedPolicyVersionId: "policy-sample-v2", history: [{ id: "evt-480-1", at: "2026-11-16T09:10:00.000Z", kind: "order_created", summary: "Order created" }] },
  { orderReference: "ARY-2026-00479", createdAt: "2026-11-15T15:45:00.000Z", orderStatus: "on_hold", productPaymentStatus: "failed", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "not_quoted", items: [item], productTotalKobo: 2500000, customer: { name: "Mina Sample", email: "mina@example.test", phone: "+2348012345003" }, deliveryAddress, acceptedPolicyVersionId: "policy-sample-v1", history: [{ id: "evt-479-1", at: "2026-11-15T15:45:00.000Z", kind: "order_created", summary: "Order created" }] },
  { orderReference: "ARY-2026-00478", createdAt: "2026-11-14T13:20:00.000Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "delivered", deliveryPaymentStatus: "paid", items: [item], productTotalKobo: 2500000, customer: { name: "Tomi Sample", email: "tomi@example.test", phone: "+2348012345004" }, deliveryAddress, acceptedPolicyVersionId: "policy-sample-v1", history: [{ id: "evt-478-1", at: "2026-11-14T13:20:00.000Z", kind: "order_created", summary: "Order created" }] },
  { orderReference: "ARY-2026-00477", createdAt: "2026-11-13T11:05:00.000Z", orderStatus: "cancelled", productPaymentStatus: "refunded", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "unpaid", items: [item], productTotalKobo: 2500000, customer: { name: "Zee Sample", email: "zee@example.test", phone: "+2348012345005" }, deliveryAddress, acceptedPolicyVersionId: "policy-sample-v1", history: [{ id: "evt-477-1", at: "2026-11-13T11:05:00.000Z", kind: "order_created", summary: "Order created" }] },
];

export const mockRefundPayments: RefundPaymentReview[] = [{
  paymentAttemptId: "4f19eb47-e960-4af2-8928-6fd2f26b92fd", orderReference: "ARY-2026-00481",
  createdAt: "2026-11-17T10:30:00.000Z", paymentStatus: "succeeded", amountKobo: "2500000",
  eligible: true, canRetry: false, maxRefundAmountKobo: "2500000", currency: "NGN", refund: null,
}];
