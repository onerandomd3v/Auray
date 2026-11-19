import type { OrderRecord } from "./types";

export function formatNaira(kobo: number) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 2 }).format(kobo / 100);
}

export function formatOrderDate(value: string) {
  return new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function statusLabel(value: string) { return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }

export function getOrderBadges(order: Pick<OrderRecord, "orderStatus" | "productPaymentStatus" | "fulfilmentStatus" | "deliveryPaymentStatus">) {
  return [
    { label: "Order", value: order.orderStatus },
    { label: "Product payment", value: order.productPaymentStatus },
    { label: "Fulfilment", value: order.fulfilmentStatus },
    { label: "Delivery payment", value: order.deliveryPaymentStatus },
  ] as const;
}

export function badgeTone(value: string): "success" | "neutral" | "warning" | "danger" {
  if (["paid", "delivered", "confirmed", "completed"].includes(value)) return "success";
  if (["pending", "processing", "unpaid", "on_hold", "refund_pending", "underpaid", "disputed"].includes(value)) return "warning";
  if (["failed", "cancelled", "refunded"].includes(value)) return "danger";
  return "neutral";
}
