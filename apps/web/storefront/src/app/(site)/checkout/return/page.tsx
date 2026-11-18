import type { Metadata } from "next";
import { ComingSoon } from "../../../../components/layout/coming-soon";

export const metadata: Metadata = { title: "Payment status", robots: { index: false }, referrer: "no-referrer" };

// Payment return: never trust query parameters; fetch the private order and show server state (COD-399).
export default function PaymentReturnPage() {
  return <ComingSoon title="Payment status" />;
}
