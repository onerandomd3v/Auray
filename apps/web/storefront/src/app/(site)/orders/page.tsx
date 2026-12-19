import type { Metadata } from "next";
import { CustomerOrderHistory } from "../../../components/customer/customer-order-history";

export const metadata: Metadata = { title: "My Orders", robots: { index: false, follow: false, noarchive: true }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

export default function OrdersPage() {
  const enabled = process.env.CUSTOMER_AUTH_ENABLED === "true" && process.env.CUSTOMER_ORDER_ACCESS_ENABLED === "true";
  return <div className="mx-auto max-w-4xl px-5 pb-32 pt-14 sm:px-8 sm:pt-20">
    {enabled ? <CustomerOrderHistory /> : <section className="border-y border-border py-12"><p className="index text-text-muted">My Orders</p><h1 className="mt-2 font-display text-display-sm text-text">Order access is unavailable</h1><p className="mt-3 max-w-xl text-small text-text-muted">Customer order access is currently unavailable. You can continue to shop as a guest or use your private receipt link.</p></section>}
  </div>;
}
