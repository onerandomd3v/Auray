import type { Metadata } from "next";
import { PaymentStatus } from "../../../../components/checkout/payment-status";
import { PageHeader } from "../../../../components/layout/page-header";
import { checkPaymentAction } from "../actions";

export const metadata: Metadata = { title: "Payment status", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/**
 * Return from Bachs. Query parameters are deliberately ignored (a browser return is not proof of payment):
 * the page reads the private order with the guest token from the HttpOnly checkout cookie and shows its state.
 */
export default async function PaymentReturnPage() {
  const initial = await checkPaymentAction();
  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PageHeader align="editorial" eyebrow="Checkout" title="Payment status" />
      <PaymentStatus initial={initial} />
    </div>
  );
}
