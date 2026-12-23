import Link from "next/link";
import { POLICY_DOCUMENTS, parsePolicyBundle } from "../../lib/policy/bundle";
import { formatPublishedDate, type PolicyLoad } from "../../lib/policy/load";
import { PageHeader } from "../layout/page-header";
import { Alert } from "../ui/alert";
import { ButtonLink } from "../ui/button";

/** Legal and Policies directory. Document wording is displayed only from the active database bundle. */
export function PolicyDocument({ load }: { load: PolicyLoad }) {
  const bundle = load.status === "published" ? parsePolicyBundle(load.policy.content) : null;
  const published = load.status === "published" ? formatPublishedDate(load.policy.publishedAt) : "";
  const publishedAt = load.status === "published" ? load.policy.publishedAt : "";
  const version = load.status === "published" ? load.policy.version : null;
  return <>
    <PageHeader align="editorial" eyebrow="Auray" title="Legal and Policies" description="Read the policies that apply to shopping with Auray." />
    {load.status === "none" && <Alert title="Policies are not available yet">
      The policy collection has not been published. Please contact Auray if you have a question about an order.
    </Alert>}
    {load.status === "unavailable" && <Alert tone="danger" title="Policies could not be loaded" action={<ButtonLink href="/policies" size="sm" variant="secondary">Try again</ButtonLink>}>
      Please try again in a moment or contact Auray for assistance.
    </Alert>}
    {load.status === "published" && !bundle && <Alert title="The complete policy collection is not published yet">
      The active version predates the five-document collection. The older published version remains in force for checkout until an owner publishes the complete collection.
    </Alert>}
    <section aria-label="Policy documents" className="mt-12 border-t border-border pt-8">
      {bundle && <p className="mb-6 text-caption text-text-muted">Active version {version}{published ? <> · Published <time dateTime={publishedAt}>{published}</time></> : null}</p>}
      <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2">
        {POLICY_DOCUMENTS.map((document) => (
          <li key={document.slug}>
            <Link href={`/policies/${document.slug}`} className="group flex min-h-28 flex-col justify-between border border-border bg-surface-raised p-5 transition-colors hover:border-olive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-olive">
              <span className="flex items-start justify-between gap-4 font-display text-title text-text">{document.title}<span aria-hidden="true" className="font-sans text-body text-text-muted transition-transform group-hover:translate-x-1">→</span></span>
              <span className="mt-3 text-small text-text-muted">{document.description}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  </>;
}
