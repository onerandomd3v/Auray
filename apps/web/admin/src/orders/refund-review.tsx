"use client";

import { useRef, useState } from "react";
import { Button } from "../components/button";
import { Alert, Badge, Feedback } from "../components/feedback";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { Input } from "../components/form-field";
import { formatOrderDate, statusLabel } from "./presentation";
import { amountInputToKobo, koboToDisplay, refundErrorMessage, type RefundAdapter, type RefundRecord } from "./refunds";
import type { RefundPaymentReview } from "./types";

export function RefundReview({ payments, adapter }: { payments: readonly RefundPaymentReview[]; adapter: RefundAdapter }) {
  const [selected, setSelected] = useState<RefundPaymentReview | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [validation, setValidation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [record, setRecord] = useState<RefundRecord | null>(null);
  const lock = useRef(false);
  const idempotencyKey = useRef("");

  function begin(payment: RefundPaymentReview) {
    if (!payment.eligible || payment.refund || busy || lock.current) return;
    setSelected(payment); setAmount(""); setReason(""); setValidation(""); setError(""); setNotice(""); setRecord(null);
    idempotencyKey.current = crypto.randomUUID();
  }

  async function submit() {
    const payment = selected;
    if (!payment || busy || lock.current) return;
    const amountKobo = amountInputToKobo(amount);
    if (!amountKobo) { setValidation("Enter a refund amount greater than zero, with up to two decimal places."); return; }
    if (BigInt(amountKobo) > BigInt(payment.maxRefundAmountKobo)) { setValidation("The amount is above the maximum refund amount shown for this payment."); return; }
    if (reason.trim().length > 500) { setValidation("Reason must be 500 characters or fewer."); return; }
    lock.current = true; setBusy(true); setValidation(""); setError(""); setNotice("");
    try {
      const result = await adapter.createRefund({ paymentAttemptId: payment.paymentAttemptId, amountKobo, idempotencyKey: idempotencyKey.current, confirmed: true, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      setRecord(result); setNotice("Refund request recorded. The status below is from the owner service.");
      setSelected(null);
    } catch (cause) {
      setError(refundErrorMessage(cause));
    } finally { lock.current = false; setBusy(false); }
  }

  async function refreshStatus(refundId: string) {
    if (busy || lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { setRecord(await adapter.getRefund(refundId)); }
    catch (cause) { setError(refundErrorMessage(cause)); }
    finally { lock.current = false; setBusy(false); }
  }

  const history = record?.auditHistory ?? selected?.auditHistory ?? [];
  return <section aria-labelledby="refund-review-heading" className="mb-8 border-y border-border py-6">
    <h2 id="refund-review-heading" className="mb-3 font-display text-title font-normal">Refund review</h2>
    {notice && <Alert tone="success" title="Refund status updated">{notice}</Alert>}
    {error && !selected && <Feedback title="Refund request needs attention">{error} Check the current status before retrying. A failed or unavailable response does not prove that no request reached the owner service.</Feedback>}
    {payments.length === 0 && <p className="m-0 text-small text-text-muted">No payment refund information was returned by the owner service.</p>}
    <div className="grid gap-4">{payments.map((payment) => {
      const currentStatus = record?.paymentAttemptId === payment.paymentAttemptId ? record.status : payment.refund?.status;
      const currentId = record?.paymentAttemptId === payment.paymentAttemptId ? record.id : payment.refund?.id;
      const currentRefundAmount = record?.paymentAttemptId === payment.paymentAttemptId
        ? { amountKobo: record.amountKobo, currency: record.currency }
        : payment.refund;
      return <article key={payment.paymentAttemptId} className="grid min-w-0 gap-3 border-b border-border pb-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="min-w-0">
          <h3 className="m-0 text-body-lg font-semibold">Payment review</h3>
          <dl className="mt-2 grid min-w-0 gap-2 text-small sm:grid-cols-2">
            <ReviewValue label="Order" value={payment.orderReference} />
            <ReviewValue label="Payment state" value={statusLabel(payment.paymentStatus)} />
            <ReviewValue label="Charged amount" value={koboToDisplay(payment.amountKobo, payment.currency)} />
            <ReviewValue label="Maximum refund amount" value={koboToDisplay(payment.maxRefundAmountKobo, payment.currency)} />
            {currentRefundAmount && <ReviewValue label="Requested amount" value={koboToDisplay(currentRefundAmount.amountKobo, currentRefundAmount.currency)} />}
            {currentStatus && <div className="grid gap-1"><dt className="text-caption text-text-muted">Refund status</dt><dd className="m-0"><Badge tone={currentStatus === "succeeded" ? "success" : currentStatus === "failed" || currentStatus === "cancelled" ? "danger" : "warning"}>{statusLabel(currentStatus)}</Badge></dd></div>}
          </dl>
          <p className="mb-0 break-all text-caption text-text-muted">Payment attempt {payment.paymentAttemptId}</p>
          {currentId && <Button variant="quiet" className="mt-2" disabled={busy} onClick={() => void refreshStatus(currentId)}>Refresh refund status</Button>}
          <h4 className="mb-1 mt-4 text-small font-semibold">Refund audit history</h4>
          {history.length ? <ol className="m-0 grid list-none gap-2 border-l border-border-strong pl-3">{history.map((event) => <li key={event.id} className="text-small"><p className="m-0 break-words">{statusLabel(event.eventType.replaceAll(".", "_"))} · {statusLabel(event.status)}</p><time className="text-caption text-text-muted" dateTime={event.at}>{formatOrderDate(event.at)}</time></li>)}</ol> : <p className="m-0 text-caption text-text-muted">The owner service returned no refund audit events for this payment.</p>}
        </div>
        <Button variant="secondary" disabled={!payment.eligible || Boolean(payment.refund) || Boolean(currentStatus) || busy} onClick={() => begin(payment)}>{payment.refund || currentStatus ? "Refund recorded" : payment.eligible ? "Review refund" : "Not eligible"}</Button>
      </article>;
    })}</div>
    <ConfirmationDialog open={Boolean(selected)} title="Confirm payment refund" description={selected ? `This will request a refund for payment attempt ${selected.paymentAttemptId}. The owner service will verify eligibility and the final outcome.` : "Review the refund request."} confirmLabel="Submit refund request" cancelLabel="Cancel" tone="danger" pending={busy} onCancel={() => { setSelected(null); setError(""); }} onConfirm={() => void submit()}>
      {selected && <div className="mt-4 grid gap-4">
        <div className="grid gap-2 border border-border p-3 text-small"><ReviewValue label="Order" value={selected.orderReference} /><ReviewValue label="Charged amount" value={koboToDisplay(selected.amountKobo, selected.currency)} /><ReviewValue label="Maximum refund amount" value={koboToDisplay(selected.maxRefundAmountKobo, selected.currency)} /><ReviewValue label="Currency" value={selected.currency} /><ReviewValue label="Payment state" value={statusLabel(selected.paymentStatus)} /></div>
        <Input id="refund-amount" label={`Amount to refund (${selected.currency})`} type="number" min="0.01" step="0.01" max={Number(selected.maxRefundAmountKobo) / 100} required value={amount} onChange={(event) => { setAmount(event.target.value); setValidation(""); }} hint="Type the exact amount you intend to refund." />
        <Input id="refund-reason" label="Reason (optional)" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        <p className="m-0 text-caption text-text-muted">Submitting this request may initiate a payment refund. The owner service decides eligibility and records the authoritative status.</p>
        {validation && <p className="m-0 text-caption text-danger" role="alert">{validation}</p>}
        {error && <Feedback title="Refund request was not confirmed">{error} Check the latest status before trying again. Your entered details remain here, and retrying will reuse the same idempotency key.</Feedback>}
      </div>}
    </ConfirmationDialog>
  </section>;
}

function ReviewValue({ label, value }: { label: string; value: string }) { return <div className="grid min-w-0 gap-0.5"><dt className="text-caption text-text-muted">{label}</dt><dd className="m-0 break-words">{value}</dd></div>; }
