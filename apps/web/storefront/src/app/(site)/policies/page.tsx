import type { Metadata } from "next";
import { PolicyDocument } from "../../../components/policy/policy-document";
import { api } from "../../../lib/api";
import { loadCurrentPolicy } from "../../../lib/policy/load";

export const metadata: Metadata = {
  title: "Business Policies",
  description: "Auray's current Business Policies: orders, payment, delivery, returns and exchanges.",
  alternates: { canonical: "/policies" },
};

// Re-read the published version at least every minute, so a new publication shows without a deploy.
export const revalidate = 60;

/** Public Business Policies (COD-431): always the active published version from the API, never a draft. */
export default async function PoliciesPage() {
  const load = await loadCurrentPolicy(api());
  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PolicyDocument load={load} />
    </div>
  );
}
