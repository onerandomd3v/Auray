"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { checkPaymentAction, resumePaymentAction, type PaymentCheck } from "../../app/(site)/checkout/actions";
import { pollDelayMs } from "../../lib/checkout/payment-state";
import { updateBag } from "../../lib/cart/store";
import { Alert } from "../ui/alert";
import { ArrowDisc, Button, ButtonLink } from "../ui/button";
import { Spinner } from "../ui/spinner";

/**
 * Payment outcome after returning from Bachs. Every state comes from the private order read on the server;
 * while confirmation is pending it polls (about two minutes), then offers to check again or return to Bachs.
 */
export function PaymentStatus({ initial }: { initial: PaymentCheck }) {
  const [check, setCheck] = useState(initial);
  const [attempt, setAttempt] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);
  const confirming = check.ok && check.state === "confirming";
  // The page origin, read after hydration so server and client HTML match.
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );

  useEffect(() => {
    if (!confirming || gaveUp) return;
    const delay = pollDelayMs(attempt);
    if (delay === null) {
      const done = window.setTimeout(() => setGaveUp(true), 0);
      return () => window.clearTimeout(done);
    }
    const timer = window.setTimeout(async () => {
      const next = await checkPaymentAction().catch(() => null);
      if (next) setCheck(next);
      setAttempt((n) => n + 1);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [confirming, attempt, gaveUp]);

  // The order is paid: the bag has done its job.
  const paid = check.ok && check.state === "paid";
  useEffect(() => {
    if (paid) updateBag(() => []);
  }, [paid]);

  const checkAgain = async () => {
    setBusy(true);
    setGaveUp(false);
    setAttempt(0);
    const next = await checkPaymentAction().catch(() => null);
    if (next) setCheck(next);
    setBusy(false);
  };

  const backToBachs = async () => {
    setBusy(true);
    setMessage(null);
    const result = await resumePaymentAction().catch(() => null);
    if (result?.kind === "redirect") {
      window.location.assign(result.url);
      return;
    }
    setBusy(false);
    setMessage(result?.kind === "error" ? result.message : "The payment page isn't available for this order. Please contact us with your order reference.");
  };

  if (!check.ok) {
    return (
      <Alert
        tone={check.reason === "error" ? "danger" : "warning"}
        title={check.reason === "error" ? "We couldn't check your payment just now" : "We can't find a payment in this browser"}
        action={
          check.reason === "error" ? (
            <Button size="sm" variant="secondary" loading={busy} onClick={checkAgain}>
              Try again
            </Button>
          ) : (
            <ButtonLink href="/support" size="sm" variant="secondary">
              Contact us
            </ButtonLink>
          )
        }
      >
        {check.reason === "error"
          ? "Your payment may still have gone through. Please try again in a moment."
          : "If you paid on another device or in another browser, contact us with your order reference and we'll confirm it for you."}
      </Alert>
    );
  }

  const reference = (
    <p className="text-small text-text-muted">
      Order reference <span className="font-semibold tabular-nums text-text">{check.orderReference}</span>
    </p>
  );

  if (check.state === "paid") {
    const href = check.receiptHref;
    const absolute = href ? `${origin}${href}` : null;
    return (
      <div className="flex max-w-2xl flex-col gap-8">
        <div className="flex flex-col gap-3">
          <h2 className="font-display text-display-sm text-text md:text-display-md">Thank you. Your payment is confirmed.</h2>
          {reference}
        </div>
        <Alert tone="quiet">
          Your total covered the products only. We&apos;ll contact you to arrange delivery and quote the delivery charge, which is paid separately outside this website.
        </Alert>
        {href ? (
          <div className="flex flex-col gap-3">
            <label htmlFor="receipt-link" className="text-small text-text">
              Your private order link
            </label>
            <p id="receipt-link-hint" className="text-caption text-text-muted">
              Keep it safe. Anyone with this link can see your order. It works for 90 days from today and is the only way to check your order online.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                ref={linkRef}
                id="receipt-link"
                readOnly
                value={absolute ?? ""}
                aria-describedby="receipt-link-hint"
                onFocus={(e) => e.currentTarget.select()}
                className="h-12 min-w-0 flex-1 border border-border-strong bg-surface-raised px-4 text-small text-text"
              />
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(absolute ?? "");
                    setCopied(true);
                  } catch {
                    linkRef.current?.select();
                  }
                }}
              >
                {copied ? "Copied" : "Copy link"}
              </Button>
            </div>
            <p role="status" className="sr-only">
              {copied ? "Link copied." : ""}
            </p>
            <ButtonLink href={href} className="self-start">
              View your order
              <ArrowDisc />
            </ButtonLink>
          </div>
        ) : null}
        <ButtonLink href="/shop" variant="link" className="self-start">
          Continue shopping
        </ButtonLink>
      </div>
    );
  }

  if (check.state === "confirming") {
    return (
      <div className="flex max-w-2xl flex-col gap-6">
        <div className="flex flex-col gap-3">
          <h2 className="font-display text-display-sm text-text md:text-display-md">{gaveUp ? "We're still waiting for confirmation" : "Confirming your payment"}</h2>
          {reference}
        </div>
        {gaveUp ? (
          <>
            <p className="text-body text-text-muted">
              Bachs hasn&apos;t confirmed this payment yet. If you finished paying, it can take a little longer. If you left the payment page, you can return to it.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Button loading={busy} onClick={checkAgain}>
                Check again
              </Button>
              <Button variant="secondary" disabled={busy} onClick={backToBachs}>
                Return to payment
              </Button>
            </div>
          </>
        ) : (
          <p role="status" className="flex items-center gap-3 text-body text-text-muted">
            <Spinner />
            Please keep this page open. This usually takes a few seconds.
          </p>
        )}
        {message ? <Alert tone="danger">{message}</Alert> : null}
      </div>
    );
  }

  if (check.state === "not_completed") {
    return (
      <div className="flex max-w-2xl flex-col gap-6">
        <div className="flex flex-col gap-3">
          <h2 className="font-display text-display-sm text-text md:text-display-md">Your payment didn&apos;t go through</h2>
          {reference}
        </div>
        <p className="text-body text-text-muted">This order has not been paid. Your bag is still saved, so you can place your order again when you&apos;re ready.</p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <ButtonLink href="/cart">
            Return to your bag
            <ArrowDisc />
          </ButtonLink>
          <ButtonLink href="/support" variant="secondary">
            Contact us
          </ButtonLink>
        </div>
      </div>
    );
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h2 className="font-display text-display-sm text-text md:text-display-md">We&apos;re reviewing your payment</h2>
        {reference}
      </div>
      <p className="text-body text-text-muted">Something about this payment needs a closer look. We&apos;ll contact you, or you can reach us with your order reference.</p>
      <ButtonLink href="/support" variant="secondary" className="self-start">
        Contact us
      </ButtonLink>
    </div>
  );
}
