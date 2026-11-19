export type OrderState = "pending" | "confirmed" | "on_hold" | "cancelled";
export type ProductPaymentState = "pending" | "paid" | "failed" | "refunded";
export type FulfilmentState = "unfulfilled" | "processing" | "dispatched" | "delivered";
export type DeliveryPaymentState = "not_quoted" | "unpaid" | "paid";

export type OrderItemSnapshot = Readonly<{
  productName: string;
  sku: string;
  size: string;
  color: string;
  quantity: number;
  unitPriceKobo: number;
  lineTotalKobo: number;
}>;

export type OrderAuditEvent = Readonly<{
  id: string;
  at: string;
  kind: "order_created" | "payment_updated" | "details_corrected";
  summary: string;
  reasonCode?: string;
}>;

/** Eligibility, maximum amount and refund history must come from an authenticated owner API. */
export type RefundPaymentReview = Readonly<{
  paymentAttemptId: string;
  orderReference: string;
  createdAt: string;
  paymentStatus: string;
  amountKobo: string;
  eligible: boolean;
  canRetry: boolean;
  maxRefundAmountKobo: string;
  currency: string;
  refund?: Readonly<{ id: string; amountKobo: string; currency: string; status: string; requestedAt: string }> | null;
}>;
export type RefundReviewPageData = Readonly<{ data: readonly RefundPaymentReview[]; nextCursor: string | null }>;
export type RefundAuditEvent = Readonly<{ id: string; refundRequestId: string; at: string; status: string; eventType: string }>;
export type RefundAuditPage = Readonly<{ data: readonly RefundAuditEvent[]; nextCursor: string | null }>;

export type OrderRecord = Readonly<{
  orderReference: string;
  createdAt: string;
  orderStatus: OrderState;
  productPaymentStatus: ProductPaymentState;
  fulfilmentStatus: FulfilmentState;
  deliveryPaymentStatus: DeliveryPaymentState;
  items: readonly OrderItemSnapshot[];
  productTotalKobo: number;
  customer: Readonly<{ name: string; email: string; phone: string }>;
  deliveryAddress: Readonly<{ line1: string; line2: string | null; city: string; state: string; postalCode: string | null; country: string }>;
  acceptedPolicyVersionId: string;
  history: readonly OrderAuditEvent[];
}>;

export type OrderQuery = Readonly<{
  q?: string;
  orderStatus?: OrderState;
  productPaymentStatus?: ProductPaymentState;
  page: number;
  pageSize: number;
}>;

export type OrderPage = Readonly<{ data: readonly OrderRecord[]; total: number }>;
export type GuestDetailsCorrection = Readonly<{
  customer: Readonly<{ name: string; email: string; phone: string }>;
  deliveryAddress: Readonly<{ line1: string; line2: string | null; city: string; state: string; postalCode: string | null; country: string }>;
  reasonCode: string;
}>;
