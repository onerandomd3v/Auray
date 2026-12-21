import type { Metadata } from "next";
import { ReceiptView } from "../../../../components/receipt/receipt-view";
import { api } from "../../../../lib/api";
import { isOrderReference } from "../../../../lib/receipt/access";

// Private order pages: never indexed, never cached, never leak the URL (and its token fragment) through referrers.
// next.config.ts also sends Cache-Control: no-store and Referrer-Policy: no-referrer for /receipt and /checkout.
export const metadata: Metadata = { title: "Your order", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ reference: string }> };

/** The private receipt page never receives the guest token during server rendering. */
export default async function ReceiptPage({ params }: Params) {
  const raw = (await params).reference;
  const reference = isOrderReference(raw) ? raw : "";
  const customerPortalEnabled = process.env.CUSTOMER_AUTH_ENABLED === "true" && process.env.CUSTOMER_ORDER_ACCESS_ENABLED === "true";
  const store = await api()
    .getStoreInfo()
    .catch(() => null);
  return (
    <div className="mx-auto max-w-4xl px-5 pb-32 pt-14 sm:px-8 sm:pt-20 print:max-w-none print:p-0">
      <ReceiptView reference={reference} store={store ? { storeName: store.storeName, supportEmail: store.supportEmail, whatsapp: store.whatsapp } : null} customerPortalEnabled={customerPortalEnabled} />
    </div>
  );
}
