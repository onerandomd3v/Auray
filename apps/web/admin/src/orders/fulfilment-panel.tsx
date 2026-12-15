"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Feedback, LoadingState } from "../components/feedback";
import { Button } from "../components/button";
import { Input, SelectField, Textarea } from "../components/form-field";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { adminFetch, apiData } from "../client/admin-fetch";
import { formatNaira, formatOrderDate, statusLabel } from "./presentation";
import type { OrderRecord } from "./types";

type FulfilmentData = Readonly<{
  orderReference: string; orderStatus: string; fulfilmentStatus: OrderRecord["fulfilmentStatus"];
  productPaymentStatus: string; version: string;
  latestDeliveryQuote: Quote | null; latestDeliveryPayment: PaymentEvent | null;
}>;
type Quote = Readonly<{ id: string; amountKobo: string; currency: "NGN"; status: "quoted" | "accepted" | "declined" | "superseded"; notes: string | null; quotedAt: string; acceptedAt: string | null }>;
type ManualDeliveryStatus = "unpaid" | "paid" | "waived" | "refunded";
type PaymentEvent = Readonly<{ id: string; status: ManualDeliveryStatus; quoteId?: string | null; notes?: string | null; recordedAt: string }>;
type AuditEvent = Readonly<{ id: string; action: string; details: Record<string, unknown>; occurredAt: string }>;
type PanelData = { fulfilment: FulfilmentData; quotes: Quote[]; history: AuditEvent[] };
type MutationIntent = { kind: "fulfilment"; status: "processing" | "dispatched" | "delivered" | "returned" }
  | { kind: "quote"; amountKobo: number; notes: string }
  | { kind: "quote-status"; quoteId: string; status: "accepted" | "declined" | "superseded" }
  | { kind: "payment"; status: ManualDeliveryStatus; quoteId: string | null; notes: string };
type Mutation = MutationIntent & { sourceRevision: string };
type NextFulfilmentStatus = Extract<Mutation, { kind: "fulfilment" }>["status"];

const nextFulfilment: Partial<Record<OrderRecord["fulfilmentStatus"], NextFulfilmentStatus>> = {
  unfulfilled: "processing", processing: "dispatched", dispatched: "delivered", delivered: "returned",
};
const paymentNext: Record<string, readonly ManualDeliveryStatus[]> = { none: ["unpaid", "paid", "waived"], unpaid: ["paid", "waived"], paid: ["refunded"], waived: [], refunded: [] };

export function FulfilmentPanel({ order, onMutationSuccess }: { order: OrderRecord; onMutationSuccess?: () => Promise<void> | void }) {
  const [data, setData] = useState<PanelData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [amount, setAmount] = useState("");
  const [quoteNotes, setQuoteNotes] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<"unpaid" | "paid" | "waived" | "refunded">("unpaid");
  const [paymentNotes, setPaymentNotes] = useState("");
  const [mutation, setMutation] = useState<Mutation | null>(null);
  const [pending, setPending] = useState(false);
  const [quoteOutcomeUncertain, setQuoteOutcomeUncertain] = useState(false);
  const lock = useRef(false);
  const sequence = useRef(0);
  const loadingRef = useRef(false);
  const loadFlight = useRef<Promise<void> | null>(null);
  const dataRef = useRef<PanelData | null>(null);
  const mutationRef = useRef<Mutation | null>(null);
  const base = `/api/admin/orders/${encodeURIComponent(order.orderReference)}`;

  const setCurrentData = useCallback((value: PanelData) => {
    dataRef.current = value;
    const currentMutation = mutationRef.current;
    if (currentMutation && currentMutation.sourceRevision !== revision(value)) {
      mutationRef.current = null;
      setMutation(null);
      setNotice("The order or delivery records changed. Review the latest details before confirming another update.");
    }
    setData(value);
  }, []);

  const load = useCallback(async (afterMutation = false): Promise<void> => {
    if (lock.current && !afterMutation) return;
    if (loadFlight.current) return loadFlight.current;
    const request = ++sequence.current;
    loadingRef.current = true;
    setLoading(true); setError("");
    const flight = (async () => {
      try {
        const [fulfilmentPayload, quotesPayload, historyPayload] = await Promise.all([
          adminFetch<unknown>(`${base}/fulfilment`), adminFetch<unknown>(`${base}/delivery-quotes`), adminFetch<unknown>(`${base}/fulfilment/history`),
        ]);
        const value = {
          fulfilment: apiData<FulfilmentData>(fulfilmentPayload),
          quotes: apiData<Quote[]>(quotesPayload),
          history: apiData<AuditEvent[]>(historyPayload),
        };
        if (request === sequence.current) {
          setCurrentData(value);
          setQuoteOutcomeUncertain(false);
        }
      } catch (reason) {
        if (request === sequence.current) {
          dataRef.current = null;
          mutationRef.current = null;
          setMutation(null);
          setData(null);
          setError(readError(reason).message);
        }
      } finally {
        if (request === sequence.current) { loadingRef.current = false; setLoading(false); }
      }
    })();
    loadFlight.current = flight;
    try { await flight; } finally { if (loadFlight.current === flight) loadFlight.current = null; }
  }, [base, setCurrentData]);

  useEffect(() => { void load(); return () => { sequence.current += 1; lock.current = false; loadFlight.current = null; }; }, [load]);

  const verified = data?.fulfilment.orderStatus === "paid" && data.fulfilment.productPaymentStatus === "succeeded";
  const next = data ? nextFulfilment[data.fulfilment.fulfilmentStatus] : undefined;
  const activeQuote = data?.quotes.find((quote) => quote.status === "quoted" || quote.status === "accepted") ?? null;
  const latestPaymentEvent = data?.fulfilment.latestDeliveryPayment ?? null;
  const hasQuoteHistory = (data?.quotes.length ?? 0) > 0;
  const latestPayment = activeQuote
    ? latestPaymentEvent?.quoteId === activeQuote.id ? latestPaymentEvent : null
    : !hasQuoteHistory && latestPaymentEvent?.quoteId == null ? latestPaymentEvent : null;
  const paymentChoices = activeQuote || !hasQuoteHistory
    ? (paymentNext[latestPayment?.status ?? "none"] ?? []).filter((status) => !activeQuote || activeQuote.status === "accepted" || (status !== "paid" && status !== "refunded"))
    : [];
  const selectedPaymentStatus = paymentChoices.includes(paymentStatus) ? paymentStatus : paymentChoices[0] ?? "unpaid";
  const paymentChoiceKey = paymentChoices.join("|");

  useEffect(() => {
    const allowedStatuses = (paymentChoiceKey ? paymentChoiceKey.split("|") : []) as ManualDeliveryStatus[];
    setPaymentStatus((current) => allowedStatuses.includes(current) ? current : allowedStatuses[0] ?? "unpaid");
  }, [paymentChoiceKey]);

  function requestMutation(intent: MutationIntent) {
    const current = dataRef.current;
    if (!current || loadingRef.current || lock.current) return;
    const value = { ...intent, sourceRevision: revision(current) } as Mutation;
    mutationRef.current = value;
    setMutation(value);
  }

  function clearMutation() { mutationRef.current = null; setMutation(null); }

  async function submit() {
    const action = mutationRef.current;
    const current = dataRef.current;
    if (!action || pending || loadingRef.current || lock.current || !current) return;
    if (action.sourceRevision !== revision(current) || !isMutationValid(action, current)) {
      clearMutation();
      setNotice("The order or selected delivery record changed. Review the latest details before confirming.");
      void load();
      return;
    }
    lock.current = true; setPending(true); setError(""); setNotice("");
    let saved = false;
    try {
      if (action.kind === "fulfilment") {
        await adminFetch(`${base}/fulfilment`, { method: "PATCH", body: JSON.stringify({ status: action.status, expectedVersion: current.fulfilment.version }) });
      } else if (action.kind === "quote") {
        await adminFetch(`${base}/delivery-quotes`, { method: "POST", body: JSON.stringify({ amountKobo: action.amountKobo, notes: action.notes || null }) });
      } else if (action.kind === "quote-status") {
        await adminFetch(`${base}/delivery-quotes/${encodeURIComponent(action.quoteId)}/status`, { method: "PUT", body: JSON.stringify({ status: action.status }) });
      } else {
        await adminFetch(`${base}/delivery-payment-events`, { method: "POST", body: JSON.stringify({ status: action.status, quoteId: action.quoteId || null, notes: action.notes || null }) });
      }
      saved = true;
      clearMutation();
      setNotice("The owner record was updated.");
      await load(true);
      await onMutationSuccess?.();
    } catch (reason) {
      const parsed = readError(reason);
      clearMutation();
      if (!saved && (parsed.status === 409 || parsed.code === "ORDER_REFUND_BLOCKS_FULFILMENT")) {
        await load(true);
        setError(parsed.message);
      } else if (!saved && action.kind === "quote" && parsed.code === "ADMIN_SERVICE_UNAVAILABLE") {
        setQuoteOutcomeUncertain(true);
        setError("The owner API could not confirm whether this quote was saved. Reload the delivery records before trying again.");
      } else if (saved) {
        setError("The record was saved, but the order summary could not be refreshed. Reload the page to verify the latest status.");
      } else setError(parsed.message);
    } finally { lock.current = false; setPending(false); }
  }

  function requestQuote() {
    const parsed = parseNairaToKobo(amount);
    if (parsed === null) { setError("Enter a positive delivery amount with no more than two decimal places."); return; }
    if (quoteNotes.length > 1000 || /\p{Cc}/u.test(quoteNotes)) { setError("Notes must be 1,000 characters or fewer and cannot contain control characters."); return; }
    setError(""); requestMutation({ kind: "quote", amountKobo: parsed, notes: quoteNotes.trim() });
  }

  return <section aria-labelledby="fulfilment-heading" className="mb-8 border-y border-border py-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 id="fulfilment-heading" className="m-0 font-display text-title font-normal">Fulfilment and delivery</h2><p className="mt-1 text-caption text-text-muted">Delivery fees are agreed and paid outside this website. These records do not change product payments.</p></div>
      {!loading && <Button variant="quiet" disabled={pending} onClick={() => void load()}>Refresh</Button>}
    </div>
    {loading && <LoadingState label="Loading fulfilment and delivery records" />}
    {error && <Feedback title="Delivery update needs attention" action={<Button variant="quiet" onClick={() => void load()}>Reload records</Button>}>{error}</Feedback>}
    {notice && <Alert tone="success" title="Record updated">{notice}</Alert>}
    {!loading && data && <>
      {!verified && <Alert tone="info" title="Product payment is not verified">Fulfilment and delivery records are read only until the latest product payment is confirmed by the owner API.</Alert>}
      <div className="mt-5 grid gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          <h3 className="font-semibold">Fulfilment status</h3>
          <p className="text-small">{statusLabel(data.fulfilment.fulfilmentStatus)}</p>
          {next && <Button disabled={!verified || pending || loading} onClick={() => requestMutation({ kind: "fulfilment", status: next })}>Mark {statusLabel(next).toLowerCase()}</Button>}
        </div>
        <div className="min-w-0">
          <h3 className="font-semibold">Delivery payment</h3>
          <p className="text-small">Latest recorded status: {statusLabel(latestPayment?.status ?? (activeQuote ? "unpaid" : "not_quoted"))}</p>
          {latestPaymentEvent && ((activeQuote && latestPaymentEvent.quoteId !== activeQuote.id) || (hasQuoteHistory && latestPaymentEvent.quoteId == null)) && <p className="text-caption text-text-muted">The previous payment record is outside the current quote and does not apply to it.</p>}
          {paymentChoices.length > 0 && <div className="mt-3 grid gap-3">
            <SelectField id="delivery-payment-status" label="Record status" value={selectedPaymentStatus} onChange={(event) => setPaymentStatus(event.target.value as typeof paymentStatus)}>
              {paymentChoices.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}
            </SelectField>
            <Input id="delivery-payment-notes" label="Notes (optional)" maxLength={1000} value={paymentNotes} onChange={(event) => setPaymentNotes(event.target.value)} />
            <div><Button disabled={!verified || pending || loading} onClick={() => {
              if (paymentNotes.length > 1000 || /\p{Cc}/u.test(paymentNotes)) { setError("Notes must be 1,000 characters or fewer and cannot contain control characters."); return; }
              requestMutation({ kind: "payment", status: selectedPaymentStatus, quoteId: activeQuote?.id ?? null, notes: paymentNotes.trim() });
            }}>Record delivery status</Button></div>
          </div>}
        </div>
      </div>

      <div className="mt-7 grid gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          <h3 className="font-semibold">Delivery quotes</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(9rem,0.7fr)_minmax(0,1.3fr)]">
            <Input id="delivery-quote-amount" label="Amount (NGN)" type="number" min="0.01" step="0.01" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
            <Textarea id="delivery-quote-notes" label="Notes (optional)" maxLength={1000} value={quoteNotes} onChange={(event) => setQuoteNotes(event.target.value)} />
          </div>
          <div className="mt-3"><Button disabled={!verified || pending || loading || quoteOutcomeUncertain} onClick={requestQuote}>Create delivery quote</Button></div>
          <ul className="mt-4 grid list-none gap-3 p-0">{data.quotes.map((quote) => <li key={quote.id} className="border-b border-border pb-3">
            <p className="m-0 font-semibold">{formatNaira(Number(quote.amountKobo))} <span className="font-normal text-text-muted">· {statusLabel(quote.status)}</span></p>
            <p className="m-0 text-caption text-text-muted">{formatOrderDate(quote.quotedAt)}{quote.notes ? ` · ${quote.notes}` : ""}</p>
            {quote.status === "quoted" && <div className="mt-2 flex flex-wrap gap-2"><Button variant="secondary" disabled={!verified || pending || loading} onClick={() => requestMutation({ kind: "quote-status", quoteId: quote.id, status: "accepted" })}>Accept</Button><Button variant="secondary" disabled={!verified || pending || loading} onClick={() => requestMutation({ kind: "quote-status", quoteId: quote.id, status: "declined" })}>Decline</Button><Button variant="quiet" disabled={!verified || pending || loading} onClick={() => requestMutation({ kind: "quote-status", quoteId: quote.id, status: "superseded" })}>Supersede</Button></div>}
          </li>)}</ul>
          {data.quotes.length === 0 && <p className="text-caption text-text-muted">No delivery quotes have been recorded.</p>}
        </div>
        <div className="min-w-0">
          <h3 className="font-semibold">Delivery and fulfilment history</h3>
          {data.history.length === 0 ? <p className="text-caption text-text-muted">No delivery or fulfilment events have been recorded.</p> : <ol className="m-0 mt-3 grid list-none gap-3 border-l border-border-strong pl-4">{data.history.map((event) => <li key={event.id} className="min-w-0"><p className="m-0 break-words text-small">{historyLabel(event.action, event.details)}</p><time className="text-caption text-text-muted" dateTime={event.occurredAt}>{formatOrderDate(event.occurredAt)}</time></li>)}</ol>}
        </div>
      </div>
    </>}
    <ConfirmationDialog open={Boolean(mutation)} title={confirmationTitle(mutation)} description={confirmationDescription(mutation, data, order.orderReference)} confirmLabel={confirmationLabel(mutation)} cancelLabel="Cancel" pending={pending || loading} onCancel={clearMutation} onConfirm={() => void submit()}>
      {mutation?.kind === "payment" && <p className="mt-3 text-small">This records an owner-entered delivery status. It does not confirm a payment gateway transaction.</p>}
    </ConfirmationDialog>
  </section>;
}

function parseNairaToKobo(value: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const [naira, fraction = ""] = value.trim().split(".");
  const amount = Number(naira) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}
function readError(value: unknown): { message: string; status?: number; code?: string } {
  const candidate = typeof value === "object" && value !== null ? value as { status?: unknown; code?: unknown } : {};
  const status = typeof candidate.status === "number" ? candidate.status : undefined;
  const code = typeof candidate.code === "string" ? candidate.code : "";
  if (status === 401 || status === 403) return { message: "Your owner session expired or lacks permission. Sign in again before continuing.", status, code };
  const messages: Record<string, string> = {
    ORDER_NOT_FOUND: "This order is no longer available.", ORDER_PAYMENT_NOT_VERIFIED: "The latest product payment is not verified. Reload after the owner API confirms payment.",
    ORDER_REFUND_BLOCKS_FULFILMENT: "An active product refund prevents this fulfilment step.", FULFILMENT_TRANSITION_INVALID: "This fulfilment step is no longer valid. The current order state has been reloaded.",
    ORDER_VERSION_CONFLICT: "The order changed while you were working. The latest state has been reloaded; review it before trying again.",
    DELIVERY_QUOTE_TRANSITION_INVALID: "This quote was already updated. The latest quote history has been reloaded.", DELIVERY_QUOTE_NOT_ACCEPTED: "Accept the quote before recording it as paid or refunded.",
    DELIVERY_QUOTE_ORDER_MISMATCH: "That quote does not belong to this order.", DELIVERY_PAYMENT_QUOTE_NOT_CURRENT: "This quote is no longer current. The latest fulfilment, quote and payment records have been reloaded; review them before recording a new status.", DELIVERY_PAYMENT_QUOTE_REQUIRED: "A delivery quote is required because this order already has quote history. Create or review the current quote before recording payment.", DELIVERY_PAYMENT_TRANSITION_INVALID: "That delivery payment status cannot follow the current quote's payment history.",
  };
  return { message: messages[code] ?? "The request could not be completed. Reload the records and try again.", status, code };
}
function confirmationTitle(value: Mutation | null) { if (!value) return "Confirm update"; if (value.kind === "fulfilment") return `Mark order ${statusLabel(value.status).toLowerCase()}?`; if (value.kind === "quote") return "Create delivery quote?"; if (value.kind === "quote-status") return `${statusLabel(value.status)} this quote?`; return `Record delivery as ${statusLabel(value.status).toLowerCase()}?`; }
function confirmationDescription(value: Mutation | null, data: PanelData | null, orderReference: string) {
  if (!value) return "Review this change before saving.";
  if (value.kind === "fulfilment") return `Order ${orderReference} will move to ${statusLabel(value.status)}. The owner API will verify payment, refund eligibility and the current state before applying this transition.`;
  if (value.kind === "quote") return `${formatNaira(value.amountKobo)} will be saved with status Quoted as an NGN delivery quote for order ${orderReference}. This records an off-platform fee and will not charge the customer online.`;
  if (value.kind === "quote-status") {
    const quote = data?.quotes.find((entry) => entry.id === value.quoteId);
    return quote
      ? `Quote ${quote.id} for ${formatNaira(Number(quote.amountKobo))} will change from ${statusLabel(quote.status)} to ${statusLabel(value.status)} on order ${orderReference}. The quote history is retained.`
      : `Quote ${value.quoteId} will change to ${statusLabel(value.status)} on order ${orderReference}.`;
  }
  const quote = data?.quotes.find((entry) => entry.id === value.quoteId);
  const target = quote ? `Current quote ${quote.id} for ${formatNaira(Number(quote.amountKobo))}` : `an unlinked pre-quote delivery payment record for order ${orderReference}`;
  return `${target} will receive a manual ${statusLabel(value.status)} observation. This does not confirm a payment gateway transaction or change product payment records.`;
}
function confirmationLabel(value: Mutation | null) { return value?.kind === "quote" ? "Create quote" : value?.kind === "payment" ? "Record status" : "Confirm"; }
function historyLabel(action: string, details: Record<string, unknown>) { const label = action.replace(/^order\.fulfilment\./, "Fulfilment: ").replace("delivery_quote.created", "Delivery quote created").replace("delivery_quote.status_changed", "Delivery quote status changed").replace("delivery_payment.recorded", "Delivery payment recorded"); const next = details.newStatus; return typeof next === "string" ? `${label} · ${statusLabel(next)}` : label; }

function revision(data: PanelData): string {
  const quoteState = data.quotes.map((quote) => `${quote.id}:${quote.amountKobo}:${quote.status}`).join("|");
  const payment = data.fulfilment.latestDeliveryPayment;
  return [data.fulfilment.version, data.fulfilment.orderStatus, data.fulfilment.productPaymentStatus, data.fulfilment.fulfilmentStatus,
    data.fulfilment.latestDeliveryQuote?.id ?? "", data.fulfilment.latestDeliveryQuote?.status ?? "", quoteState,
    payment?.id ?? "", payment?.status ?? "", payment?.quoteId ?? ""].join(";");
}

function isMutationValid(mutation: Mutation, data: PanelData): boolean {
  if (data.fulfilment.orderStatus !== "paid" || data.fulfilment.productPaymentStatus !== "succeeded") return false;
  if (mutation.kind === "fulfilment") return nextFulfilment[data.fulfilment.fulfilmentStatus] === mutation.status;
  if (mutation.kind === "quote") return Number.isSafeInteger(mutation.amountKobo) && mutation.amountKobo > 0;
  if (mutation.kind === "quote-status") return data.quotes.some((quote) => quote.id === mutation.quoteId && quote.status === "quoted");
  const activeQuote = data.quotes.find((quote) => quote.status === "quoted" || quote.status === "accepted") ?? null;
  const hasQuoteHistory = data.quotes.length > 0;
  const latestPayment = activeQuote
    ? data.fulfilment.latestDeliveryPayment?.quoteId === activeQuote.id ? data.fulfilment.latestDeliveryPayment : null
    : !hasQuoteHistory && data.fulfilment.latestDeliveryPayment?.quoteId == null ? data.fulfilment.latestDeliveryPayment : null;
  const choices = (paymentNext[latestPayment?.status ?? "none"] ?? []).filter((status) => !activeQuote || activeQuote.status === "accepted" || (status !== "paid" && status !== "refunded"));
  return choices.includes(mutation.status) && (activeQuote ? mutation.quoteId === activeQuote.id : !hasQuoteHistory && mutation.quoteId === null);
}
