import Link from "next/link";
import type { Policy } from "../../lib/api/types";
import { formatPublishedDate, type PolicyLoad } from "../../lib/policy/load";
import { PageHeader } from "../layout/page-header";
import { Alert } from "../ui/alert";
import { ButtonLink } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { policyOutline, PolicyText } from "./policy-text";

/**
 * The public Business Policies page body. Shows only the published version from the API, with its version
 * number and publication date, a contents list on wide screens, and calm states when nothing is published or
 * the API is unavailable. There is no static fallback copy, so nothing can contradict the published text.
 */
export function PolicyDocument({ load }: { load: PolicyLoad }) {
  if (load.status === "none") {
    return (
      <EmptyState
        headingLevel="h1"
        title="Our Business Policies are on their way"
        description="They haven't been published yet. Please contact us with any question about orders, delivery or returns."
        action={
          <ButtonLink href="/support" variant="secondary">
            Contact us
          </ButtonLink>
        }
      />
    );
  }
  if (load.status === "unavailable") {
    return (
      <>
        <PageHeader align="editorial" eyebrow="Policies" title="Business Policies" />
        <Alert
          tone="danger"
          title="We couldn't load our Business Policies"
          action={
            <ButtonLink href="/policies" size="sm" variant="secondary">
              Try again
            </ButtonLink>
          }
        >
          Please try again in a moment. If it keeps happening, contact us and we&apos;ll send them to you.
        </Alert>
      </>
    );
  }
  return <Published policy={load.policy} />;
}

function Published({ policy }: { policy: Policy }) {
  const outline = policyOutline(policy.content);
  const published = formatPublishedDate(policy.publishedAt);
  return (
    <>
      <PageHeader
        align="editorial"
        eyebrow={`Version ${policy.version}`}
        title="Business Policies"
        description={
          <>
            {published ? (
              <>
                Published <time dateTime={policy.publishedAt}>{published}</time>.{" "}
              </>
            ) : null}
            This is the version you accept when you place an order.
          </>
        }
      />
      <div className="grid gap-12 border-t border-border pt-12 lg:grid-cols-12 lg:gap-16">
        {outline.length > 1 ? (
          <nav aria-label="On this page" className="print:hidden lg:col-span-3">
            <div className="flex flex-col gap-4 lg:sticky lg:top-28">
              <p className="index text-text-muted">On this page</p>
              <ul className="flex flex-col gap-1">
                {outline.map((h) => (
                  <li key={h.id}>
                    <a href={`#${h.id}`} className="link-draw inline-flex min-h-8 items-center text-small text-text">
                      {h.text}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </nav>
        ) : null}
        <article aria-label={`Business Policies, version ${policy.version}`} className="max-w-prose lg:col-span-8 lg:col-start-5">
          <PolicyText content={policy.content} headingOffset={1} size="page" />
          <p className="mt-16 border-t border-border pt-6 text-caption text-text-muted">
            Questions about these policies?{" "}
            <Link href="/support" className="link-static text-text">
              Contact us
            </Link>
            .
          </p>
        </article>
      </div>
    </>
  );
}
