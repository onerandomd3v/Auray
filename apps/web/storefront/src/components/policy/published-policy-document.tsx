import Link from "next/link";
import type { StoreInfo } from "../../lib/api/types";
import { POLICY_DOCUMENTS, documentForSlug, parsePolicyBundle } from "../../lib/policy/bundle";
import { formatPublishedDate, type PolicyLoad } from "../../lib/policy/load";
import { PageHeader } from "../layout/page-header";
import { Alert } from "../ui/alert";
import { ButtonLink } from "../ui/button";
import { PolicyText } from "./policy-text";

/** Renders one document from the same active immutable bundle used by all five pages and checkout. */
export function PublishedPolicyDocument({ load, slug, store }: { load: PolicyLoad; slug: string; store: StoreInfo | null }) {
  const metadata = POLICY_DOCUMENTS.find((entry) => entry.slug === slug);
  if (!metadata) return null;
  const bundle = load.status === "published" ? parsePolicyBundle(load.policy.content) : null;
  const document = bundle ? documentForSlug(bundle, slug) : null;
  const order = POLICY_DOCUMENTS.findIndex((entry) => entry.slug === slug);
  const previous = POLICY_DOCUMENTS[(order + POLICY_DOCUMENTS.length - 1) % POLICY_DOCUMENTS.length]!;
  const next = POLICY_DOCUMENTS[(order + 1) % POLICY_DOCUMENTS.length]!;
  const published = load.status === "published" ? formatPublishedDate(load.policy.publishedAt) : "";
  const publishedAt = load.status === "published" ? load.policy.publishedAt : "";
  const version = load.status === "published" ? load.policy.version : null;
  const timeDescription = published ? <>Published <time dateTime={publishedAt}>{published}</time></> : undefined;

  return <>
    <Link href="/policies" className="link-draw mb-8 inline-flex min-h-11 items-center text-small text-text">← All policies</Link>
    <PageHeader align="editorial" eyebrow={version ? `Version ${version}` : "Policies"} title={metadata.title} description={timeDescription} />
    {!document && load.status === "none" && <Alert title="This policy has not been published yet">Please contact Auray if you need help before the policy collection is available.</Alert>}
    {!document && load.status === "unavailable" && <Alert tone="danger" title="This policy could not be loaded" action={<ButtonLink href={`/policies/${slug}`} size="sm" variant="secondary">Try again</ButtonLink>}>Please try again in a moment or contact Auray for assistance.</Alert>}
    {!document && load.status === "published" && <Alert title="This document is not in the active policy bundle">An owner must publish the complete five-document collection before this page can display policy text.</Alert>}
    {document && <>
      <article aria-label={`${metadata.title}, version ${version ?? ""}`} className="policy-print-content mt-8 border-t border-border pt-8">
        <PolicyText content={document.content} headingOffset={1} size="page" skipDocumentTitle />
      </article>
      <section className="mt-14 border-t border-border pt-7" aria-labelledby="policy-contact-heading">
        <h2 id="policy-contact-heading" className="font-display text-title font-normal text-text">Questions about this policy?</h2>
        <PolicyContact store={store} />
      </section>
      <nav aria-label="Other policies" className="mt-12 grid grid-cols-2 gap-3 border-t border-border pt-6">
        <Link href={`/policies/${previous.slug}`} className="link-static flex min-h-16 items-center border border-border p-4 text-small text-text">← {previous.title}</Link>
        <Link href={`/policies/${next.slug}`} className="link-static flex min-h-16 items-center justify-end border border-border p-4 text-right text-small text-text">{next.title} →</Link>
      </nav>
    </>}
  </>;
}

export function PolicyContact({ store }: { store: StoreInfo | null }) {
  const email = store?.supportEmail?.trim();
  const phone = store?.supportPhone?.trim();
  const address = store?.businessAddress?.trim();
  if (!email && !phone && !address) return <p className="text-small text-text-muted">Contact information is unavailable. <Link className="link-static text-text" href="/support">Visit the support page</Link>.</p>;
  return <address className="flex flex-col gap-2 not-italic text-small text-text-muted">
    {email ? <a href={`mailto:${email}`} className="link-static w-fit text-text">{email}</a> : null}
    {phone ? <a href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="link-static w-fit text-text">{phone}</a> : null}
    {address ? <span>{address}</span> : null}
  </address>;
}
