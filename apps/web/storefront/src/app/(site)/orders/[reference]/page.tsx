import type { Metadata } from "next";
import Link from "next/link";
import { CustomerOrderDetail } from "../../../../components/customer/customer-order-detail";
import { api } from "../../../../lib/api";
import { isCustomerOrderReference } from "../../../../lib/customer-portal";

export const metadata: Metadata = { title: "Order details", robots: { index: false, follow: false, noarchive: true }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

export default async function OrderDetailPage({ params }: { params: Promise<{ reference: string }> }) {
  const raw = (await params).reference;
  const reference = isCustomerOrderReference(raw) ? raw : "";
  const enabled = process.env.CUSTOMER_AUTH_ENABLED === "true" && process.env.CUSTOMER_ORDER_ACCESS_ENABLED === "true";
  const store = await api().getStoreInfo().catch(() => null);
  return <div className="mx-auto max-w-4xl px-5 pb-32 pt-14 sm:px-8 sm:pt-20">
    {!enabled ? <section className="border-y border-border py-12"><h1 className="font-display text-display-sm text-text">Order access is unavailable</h1><p className="mt-3 text-small text-text-muted">Customer order access is currently unavailable.</p><Link href="/shop" className="link-draw mt-5 inline-flex min-h-11 items-center text-small">Continue shopping</Link></section> : reference ? <CustomerOrderDetail reference={reference} supportEmail={store?.supportEmail ?? null} whatsappUrl={store?.whatsapp ?? null} /> : <section className="border-y border-border py-12"><h1 className="font-display text-display-sm text-text">Order not found</h1><p className="mt-3 text-small text-text-muted">This order reference is not valid.</p><Link href="/orders" className="link-draw mt-5 inline-flex min-h-11 items-center text-small">Back to My Orders</Link></section>}
  </div>;
}
