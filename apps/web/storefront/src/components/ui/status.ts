/**
 * Customer-facing labels and tones for the independent status fields in the public commerce
 * contract (docs/api/public-commerce-api.md). Keep these fields separate in the UI: product payment,
 * fulfilment and delivery payment never imply one another.
 */
export type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "brand";

export type OrderStatus = "pending_payment" | "paid" | "on_hold" | "cancelled" | "completed";
export type PaymentStatus = "created" | "pending" | "succeeded" | "failed" | "cancelled" | "disputed" | "underpaid" | "on_hold";
export type FulfilmentStatus = "unfulfilled" | "processing" | "dispatched" | "delivered" | "returned";
export type DeliveryPaymentStatus = "unpaid" | "paid" | "waived" | "refunded";
export type Availability = "in_stock" | "out_of_stock";

type StatusMap<K extends string> = Record<K, { label: string; tone: Tone }>;

export const orderStatus: StatusMap<OrderStatus> = {
  pending_payment: { label: "Awaiting payment", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  on_hold: { label: "On hold", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  completed: { label: "Completed", tone: "success" },
};

export const paymentStatus: StatusMap<PaymentStatus> = {
  created: { label: "Not started", tone: "neutral" },
  pending: { label: "Payment processing", tone: "info" },
  succeeded: { label: "Payment confirmed", tone: "success" },
  failed: { label: "Payment failed", tone: "danger" },
  cancelled: { label: "Payment cancelled", tone: "neutral" },
  disputed: { label: "Payment disputed", tone: "danger" },
  underpaid: { label: "Underpaid", tone: "warning" },
  on_hold: { label: "Payment on hold", tone: "warning" },
};

export const fulfilmentStatus: StatusMap<FulfilmentStatus> = {
  unfulfilled: { label: "Not yet dispatched", tone: "neutral" },
  processing: { label: "Preparing your order", tone: "info" },
  dispatched: { label: "Dispatched", tone: "info" },
  delivered: { label: "Delivered", tone: "success" },
  returned: { label: "Returned", tone: "neutral" },
};

export const deliveryPaymentStatus: StatusMap<DeliveryPaymentStatus> = {
  unpaid: { label: "Delivery fee unpaid", tone: "warning" },
  paid: { label: "Delivery fee paid", tone: "success" },
  waived: { label: "Delivery fee waived", tone: "neutral" },
  refunded: { label: "Delivery fee refunded", tone: "neutral" },
};

export const availability: StatusMap<Availability> = {
  in_stock: { label: "In stock", tone: "success" },
  out_of_stock: { label: "Sold out", tone: "neutral" },
};

export const statusMaps = {
  order: orderStatus,
  payment: paymentStatus,
  fulfilment: fulfilmentStatus,
  deliveryPayment: deliveryPaymentStatus,
  availability,
} as const;

export type StatusKind = keyof typeof statusMaps;
