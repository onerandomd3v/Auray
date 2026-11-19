import type { Metadata } from "next";
import { PolicyDocument } from "../../../components/policy/policy-document";
import { api } from "../../../lib/api";
import { loadCurrentPolicy } from "../../../lib/policy/load";

export const metadata: Metadata = {
  title: "Business Policies",
  description: "Auray's current Business Policies: orders, payment, delivery, returns and exchanges.",
  alternates: { canonical: "/policies" },
};

// Rendered per request (see the (site) layout); the API client caches the policy for 60 seconds, so a new
// publication shows within a minute without a deploy.

/** Public Business Policies (COD-431): always the active published version from the API, never a draft. */
export default async function PoliciesPage() {
  const load = await loadCurrentPolicy(api());
  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PolicyDocument load={load} />
    </div>
  );
}
