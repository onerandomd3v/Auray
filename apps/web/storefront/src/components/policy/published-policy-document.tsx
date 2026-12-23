import Link from "next/link";
import { POLICY_DOCUMENTS, documentForSlug, parsePolicyBundle } from "../../lib/policy/bundle";
import { formatPublishedDate, type PolicyLoad } from "../../lib/policy/load";
import { PageHeader } from "../layout/page-header";
import { Alert } from "../ui/alert";
import { ButtonLink } from "../ui/button";
import { PolicyText } from "./policy-text";

/** Renders one document from the same active immutable bundle used by all five pages and checkout. */
export function PublishedPolicyDocument({ load, slug }: { load: PolicyLoad; slug: string }) {
  const metadata = POLICY_DOCUMENTS.find((entry) => entry.slug === slug);
  if (!metadata) return null;
  const bundle = load.status === "published" ? parsePolicyBundle(load.policy.content) : null;
  const document = bundle ? documentForSlug(bundle, slug) : null;
  const order = POLICY_DOCUMENTS.findIndex((entry) => entry.slug === slug);
  const previous = POLICY_DOCUMENTS[(order + POLICY_DOCUMENTS.length - 1) % POLICY_DOCUMENTS.length]!;
  const next = POLICY_DOCUMENTS[(order + 1) % POLICY_DOCUMENTS.length]!;
  const published = load.status === "published" ? formatPublishedDate(load.policy.publishedAt) : "";
  const publishedAt = load.status === "published" ? load.policy.publishedAt : "";
  const timeDescription = published ? <>Published <time dateTime={publishedAt}>{published}</time></> : undefined;

  return <>
    <Link href="/policies" className="link-draw mb-8 inline-flex min-h-11 items-center text-small text-text">← All policies</Link>
    <PageHeader align="editorial" eyebrow="Policies" title={metadata.title} description={timeDescription} />
    {!document && load.status === "none" && <Alert title="This policy has not been published yet">Please contact Auray if you need help before the policy collection is available.</Alert>}
    {!document && load.status === "unavailable" && <Alert tone="danger" title="This policy could not be loaded" action={<ButtonLink href={`/policies/${slug}`} size="sm" variant="secondary">Try again</ButtonLink>}>Please try again in a moment or contact Auray for assistance.</Alert>}
    {!document && load.status === "published" && <Alert title="This document is not in the active policy bundle">An owner must publish the complete five-document collection before this page can display policy text.</Alert>}
    {document && <>
      <article aria-label={metadata.title} className="policy-print-content mt-8 border-t border-border pt-8">
        <PolicyText content={document.content} headingOffset={1} size="page" skipDocumentTitle />
      </article>
      <nav aria-label="Other policies" className="mt-12 grid grid-cols-2 gap-3 border-t border-border pt-6">
        <Link href={`/policies/${previous.slug}`} className="link-static flex min-h-16 items-center border border-border p-4 text-small text-text">← {previous.title}</Link>
        <Link href={`/policies/${next.slug}`} className="link-static flex min-h-16 items-center justify-end border border-border p-4 text-right text-small text-text">{next.title} →</Link>
      </nav>
    </>}
  </>;
}
