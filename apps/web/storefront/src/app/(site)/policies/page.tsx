import type { Metadata } from "next";
import { ComingSoon } from "../../../components/layout/coming-soon";

export const metadata: Metadata = { title: "Business Policies" };

// Public, currently published Business Policies: COD-431.
export default function PoliciesPage() {
  return <ComingSoon title="Business Policies" />;
}
