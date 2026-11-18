import type { Metadata } from "next";
import { ComingSoon } from "../../../components/layout/coming-soon";

export const metadata: Metadata = { title: "Your bag", robots: { index: false } };

// Cart and pre-checkout validation: COD-398.
export default function CartPage() {
  return <ComingSoon title="Your bag" />;
}
