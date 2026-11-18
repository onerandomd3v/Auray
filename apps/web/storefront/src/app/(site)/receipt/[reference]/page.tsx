import type { Metadata } from "next";
import { ComingSoon } from "../../../../components/layout/coming-soon";

// Private order pages: never indexed, never leak the URL (and its token fragment) through referrers.
export const metadata: Metadata = { title: "Your order", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

// Receipt and private order status, read with the token from the URL fragment: COD-402.
export default function ReceiptPage() {
  return <ComingSoon title="Your order" eyebrow="Receipt" />;
}
