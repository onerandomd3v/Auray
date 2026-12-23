import type { Metadata } from "next";
import { CheckoutFlow } from "../../../components/checkout/checkout-flow";
import { PageHeader } from "../../../components/layout/page-header";
import { Alert } from "../../../components/ui";
import { api } from "../../../lib/api";

export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/** Checkout loads the active policy on the server and remains unavailable when none is published. */
export default async function CheckoutPage() {
  const policy = await api()
    .getCurrentPolicy()
    .catch(() => null);

  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PageHeader align="editorial" title="Checkout" description="No account needed. Your details are used only for this order." />
      {policy ? (
        <CheckoutFlow initialPolicy={policy} />
      ) : (
        <Alert tone="danger" title="Checkout is unavailable right now">
          We couldn&apos;t load the Legal and Policies collection, which you need to accept before ordering. Please try again in a few minutes.
        </Alert>
      )}
    </div>
  );
}
