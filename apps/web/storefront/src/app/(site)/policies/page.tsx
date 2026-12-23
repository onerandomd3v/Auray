import type { Metadata } from "next";
import { PolicyDocument } from "../../../components/policy/policy-document";
import { api } from "../../../lib/api";
import { loadCurrentPolicy } from "../../../lib/policy/load";

export const metadata: Metadata = {
  title: "Legal and Policies",
  description: "Read Auray's Terms and Conditions, Returns and Refund, Shipping and Delivery, Privacy and Cookie policies.",
  alternates: { canonical: "/policies" },
};

// Rendered per request (see the (site) layout); the API client caches the policy for 60 seconds, so a new
// publication shows within a minute without a deploy.

/** Show the central policy directory; individual policy text comes from the active database bundle. */
export default async function PoliciesPage() {
  const load = await loadCurrentPolicy(api());
  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PolicyDocument load={load} />
    </div>
  );
}
