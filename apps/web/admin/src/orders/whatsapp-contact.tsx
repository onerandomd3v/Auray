import { MessageCircle } from "lucide-react";

type ContactOrder = Readonly<{
  orderReference: string;
  orderStatus: string;
  productPaymentStatus: string;
  fulfilmentStatus: string;
  customer: Readonly<{ name: string; whatsapp?: string | null }>;
}>;

export function whatsappContactHref(order: ContactOrder): string | null {
  const number = order.customer.whatsapp;
  if (!number || !/^\+[1-9]\d{6,14}$/.test(number)) return null;
  const firstName = order.customer.name.trim().split(/\s+/)[0] || "there";
  const paymentPending = order.orderStatus === "pending" && order.productPaymentStatus === "pending";
  const paidAndEligible = order.orderStatus === "confirmed" && order.productPaymentStatus === "paid";
  const awaitingDeliveryCoordination = paidAndEligible && ["unfulfilled", "processing"].includes(order.fulfilmentStatus);
  const dispatched = paidAndEligible && order.fulfilmentStatus === "dispatched";
  const message = awaitingDeliveryCoordination
    ? `Hi ${firstName}!\n\nThank you for shopping with Auray. We've received your payment for order ${order.orderReference} and would like to arrange delivery of your items.\n\nPlease let us know when you're available to receive your order.`
    : dispatched
      ? `Hi ${firstName}!\n\nYour order ${order.orderReference} has been dispatched. Please let us know if you need any help with delivery.`
      : paymentPending
        ? `Hi ${firstName}!\n\nThank you for shopping with Auray. We're reaching out regarding your order ${order.orderReference}. Please let us know if you need any assistance.`
        : `Hi ${firstName}!\n\nWe're contacting you about your Auray order ${order.orderReference}. Please let us know how we can help.`;
  return `https://wa.me/${number.slice(1)}?text=${encodeURIComponent(message)}`;
}

export function profileWhatsappContactHref(number: string | null): string | null {
  if (!number || !/^\+[1-9]\d{6,14}$/.test(number)) return null;
  const message = "Hello, Auray would like to get in touch with you. Please reply when convenient.";
  return `https://wa.me/${number.slice(1)}?text=${encodeURIComponent(message)}`;
}

export function WhatsAppContact({ order, detail = false }: { order: ContactOrder; detail?: boolean }) {
  const href = whatsappContactHref(order);
  if (!href) return null;
  const label = detail ? "Contact via WhatsApp" : `Contact ${order.customer.name} via WhatsApp`;
  return <a href={href} target="_blank" rel="noreferrer" aria-label={label} title="Contact via WhatsApp" className={detail
    ? "mt-4 inline-flex min-h-11 items-center gap-2 rounded-pill border border-border px-4 text-small underline focus-visible:outline-2 focus-visible:outline-offset-2"
    : "inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"}><MessageCircle aria-hidden="true" size={18} />{detail ? "Contact via WhatsApp" : null}</a>;
}
