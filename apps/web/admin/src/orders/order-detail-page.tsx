"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, KeyRound, MessageCircle, Pencil } from "lucide-react";
import { AdminShell } from "../components/admin-shell";
import { Alert, Badge, Feedback, LoadingState } from "../components/feedback";
import { Button } from "../components/button";
import { Input, SelectField } from "../components/form-field";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { PageHeader } from "../components/page-header";
import { useOrdersAdapter } from "./use-orders-adapter";
import { badgeTone, formatNaira, formatOrderDate, getOrderBadges, statusLabel } from "./presentation";
import type { GuestDetailsCorrection, OrderRecord } from "./types";
import type { OrdersAdapter } from "./adapter";
import { orderApiErrorMessage } from "./errors";
import { FulfilmentPanel } from "./fulfilment-panel";

type ShellComponent = ComponentType<{ children: ReactNode }>;
type FormValues = { name: string; email: string; phone: string; line1: string; line2: string; city: string; state: string; postalCode: string; country: string; reasonCode: string };
const reasonCodes = ["customer_request", "delivery_address_correction", "contact_information_correction", "administrative_error"] as const;

export function OrderDetailPage({ reference, adapter: providedAdapter, Shell = AdminShell }: { reference: string; adapter?: OrdersAdapter; Shell?: ShellComponent }) {
  const integration = useOrdersAdapter();
  const adapter = providedAdapter ?? integration.adapter;
  const correctionAvailable = adapter?.canCorrectGuestDetails !== false;
  const [order, setOrder] = useState<OrderRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [values, setValues] = useState<FormValues>(emptyValues);
  const [validation, setValidation] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [summaryRefreshError, setSummaryRefreshError] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const currentReference = useRef(reference);
  currentReference.current = reference;
  const loadedReference = useRef<string | null>(null);
  const readSequence = useRef(0);
  const correctionSequence = useRef(0);

  const load = useCallback(async () => {
    if (!adapter) return;
    const requestId = ++readSequence.current;
    const requestReference = reference;
    correctionSequence.current += 1;
    lock.current = false;
    loadedReference.current = null;
    setOrder(null);
    setDialogOpen(false);
    setValues(emptyValues());
    setValidation("");
    setSaveError("");
    setNotice("");
    setSummaryRefreshError("");
    setSaving(false);
    setLoading(true); setError(null);
    try {
      const result = await adapter.getOrder(requestReference);
      if (requestId !== readSequence.current || currentReference.current !== requestReference) return;
      loadedReference.current = requestReference;
      setOrder(result);
    } catch (reason) {
      if (requestId !== readSequence.current || currentReference.current !== requestReference) return;
      setError(reason);
    } finally {
      if (requestId === readSequence.current && currentReference.current === requestReference) setLoading(false);
    }
  }, [adapter, reference, retry]);

  const refreshAfterFulfilment = useCallback(async () => {
    if (!adapter) throw new Error("The owner order service is unavailable.");
    const requestId = ++readSequence.current;
    const requestReference = reference;
    try {
      const result = await adapter.getOrder(requestReference);
      if (requestId !== readSequence.current || currentReference.current !== requestReference) return;
      loadedReference.current = requestReference;
      setOrder(result);
      setSummaryRefreshError("");
    } catch (reason) {
      if (requestId === readSequence.current && currentReference.current === requestReference)
        setSummaryRefreshError("The fulfilment record was saved, but the order summary could not be refreshed. Reload the page to verify its badges.");
      throw reason;
    }
  }, [adapter, reference]);
  useEffect(() => {
    void load();
    return () => {
      readSequence.current += 1;
      correctionSequence.current += 1;
      lock.current = false;
    };
  }, [load]);

  const displayedOrder = loadedReference.current === reference && !loading && error === null ? order : null;

  function openCorrection() {
    if (!displayedOrder || loading || error !== null || saving) return;
    setValues({ name: displayedOrder.customer.name, email: displayedOrder.customer.email, phone: displayedOrder.customer.phone, line1: displayedOrder.deliveryAddress.line1, line2: displayedOrder.deliveryAddress.line2 ?? "", city: displayedOrder.deliveryAddress.city, state: displayedOrder.deliveryAddress.state, postalCode: displayedOrder.deliveryAddress.postalCode ?? "", country: displayedOrder.deliveryAddress.country, reasonCode: "" });
    setValidation(""); setSaveError(""); setDialogOpen(true);
  }

  function updateField<K extends keyof FormValues>(key: K, value: FormValues[K]) { setValues((current) => ({ ...current, [key]: value })); setValidation(""); }

  async function saveCorrection(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!adapter || !displayedOrder || loading || error !== null || saving || lock.current) return;
    const issue = validate(values);
    if (issue) { setValidation(issue); return; }
    const correctionReference = reference;
    const requestId = ++correctionSequence.current;
    lock.current = true; setSaving(true); setSaveError(""); setNotice("");
    const correction: GuestDetailsCorrection = {
      customer: { name: values.name.trim(), email: values.email.trim(), phone: values.phone.trim() },
      deliveryAddress: { line1: values.line1.trim(), line2: values.line2.trim() || null, city: values.city.trim(), state: values.state.trim(), postalCode: values.postalCode.trim() || null, country: values.country.trim().toUpperCase() },
      reasonCode: values.reasonCode,
    };
    try {
      const updated = await adapter.correctGuestDetails(correctionReference, correction);
      if (requestId !== correctionSequence.current || currentReference.current !== correctionReference) return;
      loadedReference.current = correctionReference;
      setOrder(updated); setDialogOpen(false); setNotice("Guest contact and delivery details were corrected. Order snapshots and payment states are unchanged.");
    } catch (reason) {
      if (requestId === correctionSequence.current && currentReference.current === correctionReference) setSaveError(orderApiErrorMessage(reason, "correction"));
    } finally {
      if (requestId === correctionSequence.current && currentReference.current === correctionReference) {
        lock.current = false;
        setSaving(false);
      }
    }
  }

  return <Shell>
    <div className="mb-4"><Link href="/orders" className="inline-flex min-h-11 items-center gap-2 text-caption underline underline-offset-4"><ArrowLeft aria-hidden="true" size={15} />Back to orders</Link></div>
    <PageHeader eyebrow="Order detail" title={displayedOrder?.orderReference ?? "Order"} description={displayedOrder ? `Placed ${formatOrderDate(displayedOrder.createdAt)}` : "Order data is available only through the authenticated owner API."} actions={(displayedOrder || loading || error !== null || integration.error !== null) && <Button variant="secondary" disabled={!displayedOrder || !correctionAvailable || loading || error !== null || integration.error !== null || saving} onClick={openCorrection}><Pencil aria-hidden="true" size={15} />{displayedOrder && !correctionAvailable ? "Guest correction unavailable" : "Correct guest details"}</Button>} />
    {displayedOrder && <section aria-labelledby="guest-access-recovery-heading" className="mb-6 border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 id="guest-access-recovery-heading" className="m-0 font-display text-title font-normal">Guest order link</h2>
          <p id="guest-access-recovery-note" className="mb-0 mt-2 max-w-2xl text-small text-text-muted">Reissuing a link will invalidate the previous link. Recovery is unavailable until the support verification and secure delivery procedures are approved.</p></div>
        <Button variant="secondary" disabled aria-describedby="guest-access-recovery-note"><KeyRound aria-hidden="true" size={15} />Reissue link unavailable</Button>
      </div>
    </section>}
    {!correctionAvailable && <p role="status" className="mb-4 text-caption text-text-muted">Guest detail corrections are unavailable until the owner API provides a validated, audited correction endpoint.</p>}
    {integration.error !== null && !providedAdapter && <Feedback title="Order management is unavailable" action={<Button variant="quiet" onClick={integration.retry}>Try again</Button>}>The authenticated owner order service could not be reached. No sample order data is available in this build.</Feedback>}
    {loading && integration.error === null && <LoadingState label="Loading order" />}
    {!loading && error !== null && <Feedback title="Order couldn't be loaded" action={<Button variant="quiet" onClick={() => setRetry((current) => current + 1)}>Try again</Button>}>{orderApiErrorMessage(error)}</Feedback>}
    {!loading && !error && displayedOrder && <>
      {notice && <Alert tone="success" title="Details updated">{notice}</Alert>}
      <section aria-labelledby="order-status-heading" className="mb-8 border-b border-border pb-6">
        <h2 id="order-status-heading" className="mb-3 font-display text-title font-normal">Order states</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{getOrderBadges(displayedOrder).map((badge) => <div className="min-w-0 border border-border p-3" key={badge.label}><p className="m-0 text-caption text-text-muted">{badge.label}</p><div className="mt-2"><Badge tone={badgeTone(badge.value)}>{statusLabel(badge.value)}</Badge></div></div>)}</div>
      </section>
      {summaryRefreshError && <Alert tone="info" title="Order summary is out of date">{summaryRefreshError}</Alert>}

      {!providedAdapter && <FulfilmentPanel key={displayedOrder.orderReference} order={displayedOrder} onMutationSuccess={refreshAfterFulfilment} />}

      <section aria-labelledby="items-heading" className="mb-8">
        <h2 id="items-heading" className="mb-3 font-display text-title font-normal">Items</h2>
        <div className="grid gap-3">{displayedOrder.items.map((item, index) => <article key={`${item.sku}-${index}`} className="grid min-w-0 gap-1 border-b border-border py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
          <div className="min-w-0"><h3 className="m-0 break-words text-body-lg font-semibold">{item.productName}</h3><p className="m-0 break-words text-caption text-text-muted">SKU {item.sku} · {item.size} · {item.color}</p><p className="m-0 text-caption">Quantity {item.quantity} × {formatNaira(item.unitPriceKobo)}</p></div>
          <p className="m-0 text-right font-semibold">{formatNaira(item.lineTotalKobo)}</p>
        </article>)}</div>
        <div className="flex justify-between gap-3 py-4 font-semibold"><span>Product total</span><span>{formatNaira(displayedOrder.productTotalKobo)}</span></div>
        <p className="m-0 text-caption text-text-muted">These are the item and price snapshots recorded when the order was placed.</p>
      </section>

      <section aria-labelledby="guest-heading" className="mb-8 grid min-w-0 gap-5 border-y border-border py-6 md:grid-cols-2">
        <div className="min-w-0"><h2 id="guest-heading" className="mb-3 font-display text-title font-normal">Guest details</h2><dl className="grid min-w-0 gap-3 text-small"><Info label="Name" value={displayedOrder.customer.name} /><Info label="Email" value={displayedOrder.customer.email} /><Info label="Phone" value={displayedOrder.customer.phone} /><Info label="WhatsApp" value={displayedOrder.customer.whatsapp || "Not provided"} /></dl>{displayedOrder.customer.whatsapp && <WhatsAppContact order={displayedOrder} />}</div>
        <div className="min-w-0"><h2 className="mb-3 font-display text-title font-normal">Delivery address</h2><address className="break-words text-small not-italic">{displayedOrder.deliveryAddress.line1}{displayedOrder.deliveryAddress.line2 && <><br />{displayedOrder.deliveryAddress.line2}</>}<br />{displayedOrder.deliveryAddress.city}, {displayedOrder.deliveryAddress.state}{displayedOrder.deliveryAddress.postalCode && <> {displayedOrder.deliveryAddress.postalCode}</>}<br />{displayedOrder.deliveryAddress.country}</address></div>
      </section>
      <section aria-labelledby="order-note-heading" className="mb-8"><h2 id="order-note-heading" className="mb-3 font-display text-title font-normal">Order note</h2><p className="whitespace-pre-wrap break-words text-small">{displayedOrder.orderNote || "No order note was provided."}</p></section>

      <section aria-labelledby="history-heading" className="mb-8">
        <h2 id="history-heading" className="mb-3 font-display text-title font-normal">Order history</h2>
        <ol className="m-0 grid list-none gap-3 border-l border-border-strong pl-4">{displayedOrder.history.map((event) => <li className="min-w-0" key={event.id}><p className="m-0 break-words text-small">{event.summary}</p><time className="text-caption text-text-muted" dateTime={event.at}>{formatOrderDate(event.at)}</time>{event.reasonCode && <p className="m-0 text-caption text-text-muted">Reason: {statusLabel(event.reasonCode)}</p>}</li>)}</ol>
      </section>
      <p className="text-caption text-text-muted">Accepted policy version: <code className="break-all">{displayedOrder.acceptedPolicyVersionId}</code></p>
    </>}

    <ConfirmationDialog open={dialogOpen && Boolean(displayedOrder) && !loading && error === null} title="Correct guest details" description="Only customer contact and delivery address fields will be updated. Payment, charged totals, item snapshots, fulfilment and accepted policy version remain unchanged." confirmLabel="Confirm correction" cancelLabel="Cancel" pending={saving} onCancel={() => { setDialogOpen(false); setSaveError(""); }} onConfirm={() => void saveCorrection()}>
      <form id="guest-correction-form" className="mt-4 grid gap-4" onSubmit={(event) => void saveCorrection(event)}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input id="correction-name" label="Customer name" maxLength={240} required value={values.name} onChange={(event) => updateField("name", event.target.value)} />
          <Input id="correction-email" label="Email" type="email" maxLength={320} required value={values.email} onChange={(event) => updateField("email", event.target.value)} />
          <Input id="correction-phone" label="Phone" type="tel" minLength={5} maxLength={40} required value={values.phone} onChange={(event) => updateField("phone", event.target.value)} />
          <Input id="correction-line1" label="Address line 1" maxLength={240} required value={values.line1} onChange={(event) => updateField("line1", event.target.value)} />
          <Input id="correction-line2" label="Address line 2" maxLength={240} value={values.line2} onChange={(event) => updateField("line2", event.target.value)} />
          <Input id="correction-city" label="City" maxLength={120} required value={values.city} onChange={(event) => updateField("city", event.target.value)} />
          <Input id="correction-state" label="State" maxLength={120} required value={values.state} onChange={(event) => updateField("state", event.target.value)} />
          <Input id="correction-postal" label="Postal code" maxLength={24} value={values.postalCode} onChange={(event) => updateField("postalCode", event.target.value)} />
          <Input id="correction-country" label="Country code" maxLength={2} minLength={2} required hint="Use the two-letter ISO country code." value={values.country} onChange={(event) => updateField("country", event.target.value.toUpperCase())} />
          <SelectField id="correction-reason" label="Reason for correction" required value={values.reasonCode} onChange={(event) => updateField("reasonCode", event.target.value)}><option value="">Choose a reason</option><option value="customer_request">Customer request</option><option value="delivery_address_correction">Delivery address correction</option><option value="contact_information_correction">Contact information correction</option><option value="administrative_error">Administrative error</option></SelectField>
        </div>
        {validation && <p className="m-0 text-caption text-danger" role="alert">{validation}</p>}
        {saveError && <Feedback title="Correction was not saved">{saveError} Your entries are still here; review them and retry.</Feedback>}
      </form>
    </ConfirmationDialog>
  </Shell>;
}

function Info({ label, value }: { label: string; value: string }) { return <div className="grid min-w-0 gap-0.5"><dt className="text-caption text-text-muted">{label}</dt><dd className="m-0 break-words">{value}</dd></div>; }

function WhatsAppContact({ order }: { order: OrderRecord }) {
  const number = order.customer.whatsapp;
  if (!number || !/^\+[1-9]\d{7,14}$/.test(number)) return null;
  const first = order.customer.name.trim().split(/\s+/)[0] || "there";
  const message = order.productPaymentStatus === "paid" ? `Hi ${first}!\n\nThank you for shopping with Auray. We've received your payment for order ${order.orderReference} and would like to arrange delivery of your items.\n\nPlease let us know when you're available to receive your order.` : order.productPaymentStatus === "pending" ? `Hi ${first}!\n\nThank you for shopping with Auray. We're reaching out regarding your order ${order.orderReference}. Please let us know if you need any assistance.` : `Hi ${first}!\n\nWe're contacting you about your Auray order ${order.orderReference}. Please let us know how we can help.`;
  return <a className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-pill border border-border px-4 text-small underline focus-visible:outline-2 focus-visible:outline-offset-2" href={`https://wa.me/${number.slice(1)}?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer"><MessageCircle aria-hidden="true" size={17} />Contact via WhatsApp</a>;
}

function emptyValues(): FormValues { return { name: "", email: "", phone: "", line1: "", line2: "", city: "", state: "", postalCode: "", country: "NG", reasonCode: "" }; }

function validate(values: FormValues) {
  const nonEmpty = [values.name, values.email, values.phone, values.line1, values.city, values.state].every((value) => value.trim());
  if (!nonEmpty) return "Complete the required customer and delivery fields.";
  if (values.name.trim().length > 240) return "Customer name must be 240 characters or fewer.";
  if (values.email.trim().length > 320) return "Email must be 320 characters or fewer.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) return "Enter a valid email address.";
  if (values.phone.trim().length < 5 || values.phone.trim().length > 40) return "Enter a phone number between 5 and 40 characters.";
  if (!/^[A-Za-z]{2}$/.test(values.country.trim())) return "Enter a two-letter country code.";
  if (values.line1.trim().length > 240 || values.line2.trim().length > 240 || values.city.trim().length > 120 || values.state.trim().length > 120 || values.postalCode.trim().length > 24) return "One or more address fields exceed the supported length.";
  if (!reasonCodes.includes(values.reasonCode as (typeof reasonCodes)[number])) return "Choose a reason for the correction.";
  return "";
}
