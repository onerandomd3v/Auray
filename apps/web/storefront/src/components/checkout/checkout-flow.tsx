"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { loadBag, type BagResult } from "../../app/(site)/cart/actions";
import { placeOrderAction, resumePaymentAction } from "../../app/(site)/checkout/actions";
import type { Policy } from "../../lib/api/types";
import { isDisplayablePolicy } from "../../lib/policy/bundle";
import { EMPTY_DETAILS, retryKeyAfterSameWhatsappChange, validateDetails, type DetailsDraft, type DetailsErrors, type DetailsField } from "../../lib/checkout/details";
import type { PlaceOrderResult } from "../../lib/checkout/place-order";
import { useBag, useHydrated } from "../../lib/cart/store";
import { Alert } from "../ui/alert";
import { ArrowDisc, Button, ButtonLink } from "../ui/button";
import { cx } from "../ui/cx";
import { Price } from "../ui/price";
import { EmptyState } from "../ui/empty-state";
import { DetailsForm } from "./details-form";
import { OrderSummary } from "./order-summary";
import { ReviewStep } from "./review-step";

type Step = "details" | "review";
type Notice = { tone: "danger" | "warning" | "info"; title: string; body: string; action?: "bag" | "retry" | "resume" } | null;

/**
 * Guest checkout in two steps: details, then review and pay. No account or one-time code.
 *
 * Each review gets a fresh Idempotency-Key. Network-type failures retry with the same key (the API then
 * replays or reports "in progress" instead of creating a second order); any change to the request body
 * (details, policy acceptance, bag) gets a new key, because the API cannot tell a changed body apart.
 */
export function CheckoutFlow({ initialPolicy }: { initialPolicy: Policy }) {
  const hydrated = useHydrated();
  const lines = useBag();
  const [bag, setBag] = useState<BagResult | null>(null);
  const [bagPending, startBag] = useTransition();
  const [step, setStep] = useState<Step>("details");
  const [draft, setDraft] = useState<DetailsDraft>(EMPTY_DETAILS);
  const [errors, setErrors] = useState<DetailsErrors>({});
  const [showErrorSummary, setShowErrorSummary] = useState(false);
  const [policy, setPolicy] = useState<Policy | null>(() => isDisplayablePolicy(initialPolicy) ? initialPolicy : null);
  const [accepted, setAccepted] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [stateRequired, setStateRequired] = useState(true);
  const [pendingOrder, setPendingOrder] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const latest = useRef(0);

  // Re-price the bag on the server whenever it changes.
  useEffect(() => {
    if (!hydrated || lines.length === 0) return;
    const id = ++latest.current;
    startBag(async () => {
      const next = await loadBag(lines);
      if (id === latest.current) setBag(next);
    });
  }, [hydrated, lines]);

  // A changed bag is a changed request: never reuse the key for it.
  useEffect(() => setKey(null), [lines]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  if (!hydrated) return <OrderSummary bag={null} pending />;

  if (lines.length === 0 && !pendingOrder && !redirecting) {
    return (
      <EmptyState
        title="Your bag is empty"
        description="Add pieces to your bag before checking out."
        action={
          <ButtonLink href="/shop" variant="secondary">
            Shop the collection
            <ArrowDisc />
          </ButtonLink>
        }
      />
    );
  }

  const bagView = bag?.ok ? bag.bag : null;
  const bagBlocked = !bagView || bagView.hasUnavailable || bagView.productTotalKobo === null;

  const update = (field: DetailsField, value: string) => {
    if (field === "country") setStateRequired(true);
    setDraft((d) => ({ ...d, [field]: value, ...(field === "phone" && d.sameWhatsappAsPhone ? { whatsapp: value } : {}) }));
    if (errors[field] || (field === "phone" && draft.sameWhatsappAsPhone && errors.whatsapp)) {
      setErrors((e) => ({ ...e, [field]: undefined, ...(field === "phone" && draft.sameWhatsappAsPhone ? { whatsapp: undefined } : {}) }));
    }
    setKey(null);
  };

  const changeSameWhatsapp = (same: boolean) => {
    setKey((currentKey) => retryKeyAfterSameWhatsappChange(currentKey, draft, same));
    setDraft((d) => ({ ...d, sameWhatsappAsPhone: same, whatsapp: same ? d.phone : d.whatsapp }));
    setErrors((e) => ({ ...e, whatsapp: undefined, ...(!same ? { phone: undefined } : {}) }));
  };

  const changePhoneRegion = (phoneRegion: string) => {
    setDraft((d) => ({ ...d, phoneRegion }));
    setErrors((e) => ({ ...e, phone: undefined, whatsapp: undefined }));
    setKey(null);
  };

  const toReview = () => {
    const result = validateDetails(draft, { requireState: stateRequired });
    setErrors(result.errors);
    setShowErrorSummary(true);
    if (!result.details) return false;
    setNotice(null);
    setStep("review");
    window.scrollTo({ top: 0 });
    return true;
  };

  const toDetails = () => {
    setStep("details");
    setShowErrorSummary(false);
    window.scrollTo({ top: 0 });
  };

  const follow = (result: Extract<PlaceOrderResult, { kind: "redirect" | "payment_pending" | "error" }>) => {
    if (result.kind === "redirect") {
      setRedirecting(true);
      window.location.assign(result.url);
      return;
    }
    if (result.kind === "payment_pending") {
      setPendingOrder(result.orderReference);
      setNotice({
        tone: "info",
        title: `Order ${result.orderReference} is placed`,
        body: "We're still preparing the secure payment page. This can take a moment.",
        action: "resume",
      });
      return;
    }
    setNotice({ tone: "danger", title: "Payment couldn't start", body: result.message, action: "resume" });
  };

  const place = async () => {
    if (!policy || !isDisplayablePolicy(policy)) {
      setAccepted(false);
      setKey(null);
      setNotice({ tone: "danger", title: "Our Legal and Policies collection is unavailable", body: "We could not verify and display the current policy collection. Refresh checkout before placing an order." });
      return;
    }
    if (!accepted) {
      setErrors((e) => ({ ...e, policy: "Please read and accept the Legal and Policies collection to continue." }));
      return;
    }
    const idempotencyKey = key ?? crypto.randomUUID();
    setKey(idempotencyKey);
    setSubmitting(true);
    setNotice(null);
    const result = await placeOrderAction({
      lines,
      details: draft,
      acceptedPolicyVersionId: policy.versionId,
      policyAccepted: accepted,
      idempotencyKey,
    }).catch(() => ({ kind: "error", message: "We couldn't reach the shop just now. Please try again.", retryAfterSeconds: null }) as const);
    setSubmitting(false);

    switch (result.kind) {
      case "redirect":
      case "payment_pending":
        follow(result);
        return;
      case "replay":
        setNotice({
          tone: "warning",
          title: `Order ${result.orderReference} was already placed`,
          body: "For your security we can't reopen it here. If you didn't finish paying, contact us with this reference and we'll help.",
        });
        return;
      case "in_progress":
        setNotice({ tone: "info", title: "Your order is still being placed", body: "Please wait a few seconds, then try again. You won't be charged twice.", action: "retry" });
        return;
      case "invalid": {
        setErrors(result.errors);
        setKey(null);
        const detailErrors = Object.keys(result.errors).some((f) => f !== "policy");
        if (detailErrors) {
          setShowErrorSummary(true);
          setStep("details");
        }
        return;
      }
      case "policy_changed":
        setPolicy(isDisplayablePolicy(result.policy) ? result.policy : null);
        setAccepted(false);
        setKey(null);
        setNotice(result.policy && isDisplayablePolicy(result.policy)
          ? { tone: "warning", title: "Our Legal and Policies collection has been updated", body: "Please read the new version below and accept it to continue." }
          : { tone: "danger", title: "Our Legal and Policies collection is unavailable", body: "We could not verify and display the current policy collection. Refresh checkout before placing an order." });
        return;
      case "unavailable":
        setKey(null);
        setNotice({ tone: "warning", title: "Some pieces just sold out", body: "Your bag has been updated. Review it, then continue to checkout.", action: "bag" });
        setBag(null);
        startBag(async () => setBag(await loadBag(lines)));
        return;
      case "error":
        setNotice({
          tone: "danger",
          title: "Your order wasn't placed",
          body: result.retryAfterSeconds ? `${result.message} You can try again in about ${result.retryAfterSeconds} seconds.` : result.message,
          action: "retry",
        });
        return;
    }
  };

  const resume = async () => {
    setSubmitting(true);
    const result = await resumePaymentAction().catch(() => ({ kind: "error", message: "We couldn't reach the shop just now. Please try again.", retryAfterSeconds: null }) as const);
    setSubmitting(false);
    follow(result);
  };

  const steps: Array<{ id: Step; label: string }> = [
    { id: "details", label: "Details" },
    { id: "review", label: "Review and pay" },
  ];

  return (
    <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
      <div className="flex flex-col gap-8 lg:col-span-7">
        {/* Phones: the order summary folds away at the top, with the total always visible. */}
        <details className="group border-y border-border lg:hidden">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 py-3 text-small text-text [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2">
              <span className="group-open:hidden">Show order summary</span>
              <span className="hidden group-open:inline">Hide order summary</span>
              <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3 transition-transform duration-300 group-open:rotate-180" fill="none">
                <path d="m3 6 5 5 5-5" stroke="currentColor" />
              </svg>
            </span>
            <span className="text-body-lg">{bagView?.productTotalKobo != null ? <Price amountKobo={bagView.productTotalKobo} /> : null}</span>
          </summary>
          <div className="pb-4">
            <OrderSummary bag={bagView} pending={bagPending} />
          </div>
        </details>
        <ol className="flex gap-6 text-caption text-text-muted" aria-label="Checkout steps">
          {steps.map((s, i) => (
            <li key={s.id} aria-current={step === s.id ? "step" : undefined} className={cx("flex items-center gap-2", step === s.id && "text-text")}>
              <span className={cx("flex size-6 items-center justify-center rounded-pill border text-[0.6875rem] tabular-nums", step === s.id ? "border-text bg-text text-text-inverse" : "border-border")}>
                {i + 1}
              </span>
              {s.label}
            </li>
          ))}
        </ol>

        <h2 ref={headingRef} tabIndex={-1} className="font-display text-display-sm text-text focus:outline-none md:text-display-md">
          {step === "details" ? "Your details" : "Review and pay"}
        </h2>

        {redirecting ? (
          <Alert tone="info" title="Taking you to Bachs to pay">
            Please don&apos;t close this page.
          </Alert>
        ) : null}

        {notice ? (
          <Alert
            tone={notice.tone}
            title={notice.title}
            action={
              notice.action === "bag" ? (
                <ButtonLink href="/cart" size="sm" variant="secondary">
                  Review your bag
                </ButtonLink>
              ) : notice.action === "retry" ? (
                <Button size="sm" variant="secondary" loading={submitting} onClick={place}>
                  Try again
                </Button>
              ) : notice.action === "resume" ? (
                <Button size="sm" loading={submitting} onClick={resume}>
                  Continue to payment
                </Button>
              ) : undefined
            }
          >
            {notice.body}
          </Alert>
        ) : null}

        {bag && !bag.ok ? (
          <Alert tone="danger" title="Your bag couldn't be checked">
            {bag.message}
          </Alert>
        ) : bagView?.hasUnavailable ? (
          <Alert
            tone="warning"
            title="Some pieces are no longer available"
            action={
              <ButtonLink href="/cart" size="sm" variant="secondary">
                Review your bag
              </ButtonLink>
            }
          >
            Remove them from your bag to continue.
          </Alert>
        ) : null}

        {pendingOrder ? null : step === "details" ? (
          <DetailsForm draft={draft} errors={errors} showSummary={showErrorSummary} disabled={submitting} onChange={update} onSameWhatsappChange={changeSameWhatsapp} onPhoneRegionChange={changePhoneRegion} onSubdivisionRequirementChange={setStateRequired} onSubmit={toReview} />
        ) : policy ? (
          <ReviewStep
            draft={draft}
            policy={policy}
            accepted={accepted}
            policyError={errors.policy}
            totalKobo={bagView?.productTotalKobo ?? null}
            disabled={submitting || redirecting || bagBlocked || bagPending}
            submitting={submitting || redirecting}
            onAcceptedChange={(value) => {
              setAccepted(value);
              setKey(null);
              if (value) setErrors((e) => ({ ...e, policy: undefined }));
            }}
            onEdit={toDetails}
            onPlace={place}
          />
        ) : (
          <Alert tone="danger" title="Our Legal and Policies collection is unavailable" action={<Button size="sm" variant="secondary" onClick={() => window.location.reload()}>Refresh checkout</Button>}>
            We could not verify and display the complete current policy collection. You cannot accept or place an order until checkout has a valid policy bundle.
          </Alert>
        )}
      </div>

      <aside className="hidden lg:col-span-5 lg:block">
        <div className="lg:sticky lg:top-28">
          <OrderSummary bag={bagView} pending={bagPending} />
        </div>
      </aside>
    </div>
  );
}
