import type { Metadata } from "next";
import { ComingSoon } from "../../../components/layout/coming-soon";

export const metadata: Metadata = { title: "Checkout", robots: { index: false } };

// Guest checkout, policy acceptance and payment redirect: COD-399.
export default function CheckoutPage() {
  return <ComingSoon title="Checkout" />;
}
