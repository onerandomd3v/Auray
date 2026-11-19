import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Alert, Button, Price } from "../../../../components/ui";
import { mockApi } from "../../../../lib/api";
import { CHECKOUT_COOKIE, decodeSession } from "../../../../lib/checkout/session";
import { mockPayAction } from "../actions";

export const metadata: Metadata = { title: "Mock payment", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/**
 * Development stand-in for the Bachs hosted checkout. It exists only in mock mode (404 when the live API is
 * configured) and lets you choose the outcome the real API would learn from verified Bachs inquiries.
 */
export default async function MockPaymentPage() {
  const mock = mockApi();
  if (!mock) notFound();
  const session = decodeSession((await cookies()).get(CHECKOUT_COOKIE)?.value);
  const order = session ? await mock.getGuestOrder(session.orderReference, session.guestAccessToken).catch(() => null) : null;

  return (
    <div className="mx-auto flex max-w-narrow flex-col gap-8 px-5 py-20">
      <Alert tone="warning" title="Development only">
        This page stands in for the Bachs hosted checkout. It never appears when the live API is configured.
      </Alert>
      {order ? (
        <>
          <div className="flex flex-col gap-2">
            <h1 className="font-display text-display-sm text-text">Pay {order.orderReference}</h1>
            <p className="text-body text-text-muted">
              Amount <Price amountKobo={order.productTotal.amountKobo} className="text-text" /> (products only)
            </p>
          </div>
          <form action={mockPayAction} className="flex flex-col gap-3">
            <Button type="submit" name="outcome" value="succeeded" size="lg" fullWidth>
              Pay successfully
            </Button>
            <Button type="submit" name="outcome" value="delayed" variant="secondary" fullWidth>
              Pay, confirmed after a delay
            </Button>
            <Button type="submit" name="outcome" value="failed" variant="secondary" fullWidth>
              Payment fails
            </Button>
            <Button type="submit" name="outcome" value="cancelled" variant="secondary" fullWidth>
              Cancel and return
            </Button>
          </form>
        </>
      ) : (
        <p className="text-body text-text-muted">No order in progress in this browser.</p>
      )}
    </div>
  );
}
