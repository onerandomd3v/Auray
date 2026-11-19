"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../components/button";
import { Alert, Badge, Feedback, LoadingState } from "../components/feedback";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { Input } from "../components/form-field";
import { formatOrderDate, statusLabel } from "./presentation";
import { amountInputToKobo, koboToDisplay, refundErrorMessage, type RefundAdapter, type RefundRecord, type RefundRequest } from "./refunds";
import type { RefundAuditEvent, RefundAuditPage, RefundPaymentReview } from "./types";

type DialogMode = "new" | "retry" | "recover";

export function RefundReview({ payments, adapter }: { payments: readonly RefundPaymentReview[]; adapter: RefundAdapter }) {
  return <section aria-labelledby="refund-review-heading" className="mb-8 border-y border-border py-6">
    <h2 id="refund-review-heading" className="mb-3 font-display text-title font-normal">Refund review</h2>
    {payments.length === 0 && <p className="m-0 text-small text-text-muted">No payment refund information was returned by the owner service.</p>}
    <div className="grid gap-4">{payments.map((payment) => <PaymentRefundReview key={payment.paymentAttemptId} payment={payment} adapter={adapter} />)}</div>
  </section>;
}

function PaymentRefundReview({ payment, adapter }: { payment: RefundPaymentReview; adapter: RefundAdapter }) {
  const [record, setRecord] = useState<RefundRecord | null>(null);
  const [intent, setIntent] = useState<RefundRequest | null>(null);
  const [mode, setMode] = useState<DialogMode | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [validation, setValidation] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const lock = useRef(false);
  const requestVersion = useRef(0);

  const currentRefund = record ?? payment.refund ?? null;
  const currentStatus = currentRefund?.status;
  const canRetry = record?.canRetry ?? payment.canRetry;
  const unresolvedIntent = intent !== null;

  function begin(nextMode: DialogMode) {
    if (busy || lock.current) return;
    if (intent) {
      setMode("recover"); setAmount(koboToInput(intent.amountKobo));
      setReason(intent.reason ?? ""); setValidation(""); return;
    }
    if (nextMode === "new" && (!payment.eligible || currentRefund)) return;
    if (nextMode === "retry" && (!canRetry || !currentRefund || !["failed", "cancelled"].includes(currentRefund.status))) return;
    setMode(nextMode); setAmount(nextMode === "retry" && currentRefund ? koboToInput(currentRefund.amountKobo) : "");
    setReason(""); setValidation(""); setError(""); setNotice("");
  }

  async function submit() {
    if (!mode || busy || lock.current) return;
    let submitted = intent;
    if (!submitted) {
      const amountKobo = amountInputToKobo(amount);
      if (!amountKobo) { setValidation("Enter a refund amount greater than zero, with up to two decimal places."); return; }
      if (BigInt(amountKobo) > BigInt(payment.maxRefundAmountKobo)) { setValidation("The amount is above the maximum refund amount shown for this payment."); return; }
      if (reason.trim().length > 500) { setValidation("Reason must be 500 characters or fewer."); return; }
      submitted = Object.freeze({
        paymentAttemptId: payment.paymentAttemptId,
        amountKobo,
        idempotencyKey: crypto.randomUUID(),
        confirmed: true as const,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(mode === "retry" && currentRefund ? { retryOfRefundId: currentRefund.id } : {}),
      });
      setIntent(submitted);
    }

    lock.current = true; requestVersion.current += 1; setBusy(true); setValidation(""); setError(""); setNotice("");
    try {
      const result = await adapter.createRefund(submitted);
      if (result.paymentAttemptId !== payment.paymentAttemptId) throw new Error("The owner service returned a refund for a different payment attempt.");
      setRecord(result); setIntent(null); setMode(null);
      setNotice("The owner service returned the current refund status for this payment.");
    } catch (cause) {
      // Keep the exact request key and payload. A network error cannot prove the owner service did not accept it.
      setError(refundErrorMessage(cause));
    } finally { lock.current = false; setBusy(false); }
  }

  async function refreshStatus() {
    const refundId = currentRefund?.id;
    if (!refundId || busy || lock.current) return;
    lock.current = true; const version = ++requestVersion.current; setRefreshing(true); setError("");
    try {
      const result = await adapter.getRefund(refundId);
      if (version === requestVersion.current && result.paymentAttemptId === payment.paymentAttemptId && result.id === refundId) setRecord(result);
    } catch (cause) {
      if (version === requestVersion.current) setError(refundErrorMessage(cause));
    } finally {
      if (version === requestVersion.current) setRefreshing(false);
      lock.current = false;
    }
  }

  const actionLabel = unresolvedIntent ? "Resolve refund request"
    : currentRefund && canRetry && ["failed", "cancelled"].includes(currentRefund.status) ? "Retry refund"
      : currentRefund ? "Refund recorded" : payment.eligible ? "Review refund" : "Not eligible";
  const actionDisabled = busy || (unresolvedIntent ? false : currentRefund ? actionLabel !== "Retry refund" : !payment.eligible);
  const dialogTitle = mode === "recover" ? "Resolve refund request" : mode === "retry" ? "Confirm refund retry" : "Confirm payment refund";
  const dialogConfirm = mode === "recover" ? "Retry original request" : mode === "retry" ? "Confirm refund retry" : "Submit refund request";

  return <article className="grid min-w-0 gap-3 border-b border-border pb-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
    <div className="min-w-0">
      <h3 className="m-0 text-body-lg font-semibold">Payment review</h3>
      <dl className="mt-2 grid min-w-0 gap-2 text-small sm:grid-cols-2">
        <ReviewValue label="Order" value={payment.orderReference} />
        <ReviewValue label="Payment state" value={statusLabel(payment.paymentStatus)} />
        <ReviewValue label="Charged amount" value={koboToDisplay(payment.amountKobo, payment.currency)} />
        <ReviewValue label="Maximum refund amount" value={koboToDisplay(payment.maxRefundAmountKobo, payment.currency)} />
        {currentRefund && <ReviewValue label="Requested amount" value={koboToDisplay(currentRefund.amountKobo, currentRefund.currency)} />}
        {currentStatus && <div className="grid gap-1"><dt className="text-caption text-text-muted">Refund status</dt><dd className="m-0"><Badge tone={currentStatus === "succeeded" ? "success" : currentStatus === "failed" || currentStatus === "cancelled" ? "danger" : "warning"}>{statusLabel(currentStatus)}</Badge></dd></div>}
      </dl>
      <p className="mb-0 break-all text-caption text-text-muted">Payment attempt {payment.paymentAttemptId}</p>
      {currentRefund && <Button variant="quiet" className="mt-2" disabled={refreshing || busy} onClick={() => void refreshStatus()}>{refreshing ? "Refreshing…" : "Refresh refund status"}</Button>}
      {notice && <Alert tone="success" title="Refund status received">{notice}</Alert>}
      {error && !mode && <Feedback title={unresolvedIntent ? "Refund request outcome is uncertain" : "Refund status needs attention"}>{error} {unresolvedIntent ? "The submitted amount and reason are locked. Retry the same request to resolve its status before starting a different intent." : "Try refreshing this payment’s refund status."}</Feedback>}
      <RefundAuditHistory paymentAttemptId={payment.paymentAttemptId} adapter={adapter} />
    </div>
    <Button variant="secondary" disabled={actionDisabled} onClick={() => begin(unresolvedIntent ? "recover" : currentRefund ? "retry" : "new")}>{actionLabel}</Button>
    <ConfirmationDialog open={Boolean(mode)} title={dialogTitle} description={mode === "recover"
      ? "This repeats the exact submitted request with its original idempotency key. It can resolve an uncertain response without creating a different refund intent."
      : mode === "retry" && currentRefund
        ? `The previous request ${currentRefund.id} is ${statusLabel(currentRefund.status)}. The owner service must still permit a new attempt for this payment.`
        : `This will request a refund for payment attempt ${payment.paymentAttemptId}. The owner service will verify eligibility and the final outcome.`}
    confirmLabel={dialogConfirm} cancelLabel="Cancel" tone="danger" pending={busy} onCancel={() => setMode(null)} onConfirm={() => void submit()}>
      {mode && <div className="mt-4 grid gap-4">
        <div className="grid gap-2 border border-border p-3 text-small"><ReviewValue label="Order" value={payment.orderReference} /><ReviewValue label="Charged amount" value={koboToDisplay(payment.amountKobo, payment.currency)} /><ReviewValue label="Maximum refund amount" value={koboToDisplay(payment.maxRefundAmountKobo, payment.currency)} /><ReviewValue label="Currency" value={payment.currency} /><ReviewValue label="Payment state" value={statusLabel(payment.paymentStatus)} />{currentRefund && <ReviewValue label="Previous refund request" value={`${currentRefund.id} · ${statusLabel(currentRefund.status)}`} />}</div>
        <Input id={`refund-amount-${payment.paymentAttemptId}`} label={`Amount to refund (${payment.currency})`} type="number" min="0.01" step="0.01" max={Number(payment.maxRefundAmountKobo) / 100} required value={amount} disabled={unresolvedIntent} onChange={(event) => { setAmount(event.target.value); setValidation(""); }} hint={unresolvedIntent ? "The submitted amount is locked to its original idempotency key." : "Type the exact amount you intend to refund."} />
        <Input id={`refund-reason-${payment.paymentAttemptId}`} label="Reason (optional)" maxLength={500} value={reason} disabled={unresolvedIntent} onChange={(event) => setReason(event.target.value)} />
        <p className="m-0 text-caption text-text-muted">Submitting this request may initiate a payment refund. The owner service decides eligibility and records the authoritative status.</p>
        {validation && <p className="m-0 text-caption text-danger" role="alert">{validation}</p>}
        {error && <Feedback title={unresolvedIntent ? "Refund request outcome is uncertain" : "Refund request was not confirmed"}>{error} The submitted request is preserved. Retrying will reuse the identical amount, reason, payment and idempotency key.</Feedback>}
      </div>}
    </ConfirmationDialog>
  </article>;
}

function RefundAuditHistory({ paymentAttemptId, adapter }: { paymentAttemptId: string; adapter: RefundAdapter }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<RefundAuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const seenCursors = useRef(new Set<string>());
  const requestLock = useRef(false);

  useEffect(() => () => { sequence.current += 1; }, []);

  async function load(nextCursor?: string) {
    if (requestLock.current || loading || loadingMore || (nextCursor && seenCursors.current.has(nextCursor))) return;
    requestLock.current = true;
    const requestId = ++sequence.current;
    if (nextCursor) { setLoadingMore(true); seenCursors.current.add(nextCursor); } else { setLoading(true); setEvents([]); setCursor(null); }
    setError("");
    try {
      const page: RefundAuditPage = await adapter.listRefundHistory(paymentAttemptId, nextCursor);
      if (requestId !== sequence.current) return;
      setEvents((current) => {
        const ids = new Set(current.map((event) => event.id));
        return [...current, ...page.data.filter((event) => !ids.has(event.id))];
      });
      setCursor(page.nextCursor);
    } catch {
      if (requestId === sequence.current) { setError("The payment audit history could not be loaded. Retry to continue."); if (nextCursor) seenCursors.current.delete(nextCursor); }
    } finally {
      requestLock.current = false;
      if (requestId === sequence.current) { setLoading(false); setLoadingMore(false); }
    }
  }

  return <div className="mt-4">
    <Button variant="quiet" onClick={() => { const next = !open; setOpen(next); if (next && events.length === 0) void load(); }} aria-expanded={open}>
      {open ? "Hide refund audit history" : "View refund audit history"}
    </Button>
    {open && <div className="mt-2">
      <h4 className="mb-1 mt-2 text-small font-semibold">Refund audit history for this payment</h4>
      {loading && <LoadingState label="Loading payment refund audit history" />}
      {error && <Feedback title="Audit history unavailable" action={<Button variant="quiet" disabled={loadingMore} onClick={() => void load(cursor ?? undefined)}>Retry</Button>}>{error}</Feedback>}
      {!loading && events.length === 0 && !error && <p className="m-0 text-caption text-text-muted">The owner service returned no refund audit events for this payment.</p>}
      {events.length > 0 && <ol className="m-0 grid list-none gap-2 border-l border-border-strong pl-3">{events.map((event) => <li key={event.id} className="text-small">
        <p className="m-0 break-words">{statusLabel(event.eventType.replaceAll(".", "_"))} · {statusLabel(event.status)}</p>
        <p className="m-0 break-all text-caption text-text-muted">Refund request {event.refundRequestId}</p>
        <time className="text-caption text-text-muted" dateTime={event.at}>{formatOrderDate(event.at)}</time>
      </li>)}</ol>}
      {cursor && <div className="mt-3"><Button variant="secondary" disabled={loadingMore} onClick={() => void load(cursor)}>{loadingMore ? "Loading…" : "Load older refund events"}</Button></div>}
    </div>}
  </div>;
}

function ReviewValue({ label, value }: { label: string; value: string }) { return <div className="grid min-w-0 gap-0.5"><dt className="text-caption text-text-muted">{label}</dt><dd className="m-0 break-words">{value}</dd></div>; }

function koboToInput(kobo: string): string {
  if (!/^[0-9]+$/.test(kobo)) return "";
  const amount = BigInt(kobo);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}`;
}
