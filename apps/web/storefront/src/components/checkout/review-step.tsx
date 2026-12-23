"use client";

import Link from "next/link";
import type { Policy } from "../../lib/api/types";
import { countryName } from "../../lib/checkout/countries";
import type { DetailsDraft } from "../../lib/checkout/details";
import { PolicyBundleText } from "../policy/policy-bundle-text";
import { ArrowDisc, Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Price } from "../ui/price";

type Props = {
  draft: DetailsDraft;
  policy: Policy;
  accepted: boolean;
  policyError?: string;
  totalKobo: number | null;
  disabled: boolean;
  submitting: boolean;
  onAcceptedChange: (accepted: boolean) => void;
  onEdit: () => void;
  onPlace: () => void;
};

/**
 * Review and pay: the customer's details to confirm, the active policy in full with an unchecked
 * acceptance box, and the product-only total with the delivery disclosure right above the pay button.
 */
export function ReviewStep({ draft, policy, accepted, policyError, totalKobo, disabled, submitting, onAcceptedChange, onEdit, onPlace }: Props) {
  const address = [draft.line1, draft.line2, draft.city, draft.state, draft.postalCode, countryName(draft.country)].filter(Boolean);
  return (
    <div className="flex flex-col gap-10">
      <section aria-labelledby="review-details" className="grid gap-8 border-y border-border py-8 sm:grid-cols-2">
        <h2 id="review-details" className="sr-only">
          Your details
        </h2>
        <div className="flex flex-col gap-2">
          <h3 className="text-caption text-text-muted">Contact</h3>
          <p className="text-small text-text">{draft.name}</p>
          <p className="text-small text-text">{draft.email}</p>
          <p className="text-small text-text">{draft.phone}</p>
          {draft.whatsapp ? <p className="text-small text-text">WhatsApp: {draft.whatsapp}</p> : null}
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-caption text-text-muted">Deliver to</h3>
          <address className="text-small not-italic text-text">
            {address.map((line, i) => (
              <span key={i} className="block">
                {line}
              </span>
            ))}
          </address>
        </div>
        <button type="button" onClick={onEdit} disabled={submitting} className="link-static inline-flex min-h-6 items-center justify-self-start text-caption text-text sm:col-span-2">
          Edit details
        </button>
      </section>
      {draft.orderNote.trim() && <section aria-labelledby="review-order-note"><h2 id="review-order-note" className="font-display text-title text-text">Order note</h2><p className="whitespace-pre-wrap break-words text-small text-text">{draft.orderNote}</p></section>}

      <section aria-labelledby="policy-title" className="flex flex-col gap-5">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="policy-title" className="font-display text-title text-text">
            Legal and Policies
          </h2>
          <Link href="/policies" target="_blank" rel="noopener" className="link-static inline-flex min-h-6 items-center text-caption text-text">
            Open in a new tab<span className="sr-only"> (version {policy.version})</span>
          </Link>
        </div>
        <div
          tabIndex={0}
          role="region"
            aria-label={`Legal and Policies, version ${policy.version}`}
          className="max-h-72 overflow-y-auto border border-border bg-surface-raised p-5 focus-visible:outline-offset-2"
        >
          <PolicyBundleText content={policy.content} headingOffset={2} />
        </div>
        <Checkbox
          id="policy-accepted"
          name="policyAccepted"
          checked={accepted}
          disabled={submitting}
          onChange={(e) => onAcceptedChange(e.target.checked)}
          error={policyError}
          label={`I have read and accept the Legal and Policies collection (version ${policy.version}).`}
          description="Required to place your order. This does not sign you up to any marketing."
        />
      </section>

      <section aria-labelledby="pay-title" className="flex flex-col gap-5 border-t border-border pt-8">
        <h2 id="pay-title" className="sr-only">
          Pay
        </h2>
        <p className="text-small text-text">
          You pay {totalKobo !== null ? <Price amountKobo={totalKobo} className="font-semibold" /> : "the product total"} now, for the products only.{" "}
          <span className="text-text-muted">
            Delivery is not included. After you order, we arrange delivery and contact you with a quote, paid separately outside this website.
          </span>
        </p>
        <Button size="lg" fullWidth disabled={disabled} loading={submitting} onClick={onPlace}>
          {submitting ? "Placing your order" : "Place order and pay"}
          {submitting ? null : <ArrowDisc />}
        </Button>
        <p className="text-caption text-text-muted">You will be taken to Bachs, our payment provider, to pay securely. Your order is confirmed once Bachs confirms the payment.</p>
      </section>
    </div>
  );
}
