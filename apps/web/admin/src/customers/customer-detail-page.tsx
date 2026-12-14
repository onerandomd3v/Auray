"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminShell } from "../components/admin-shell";
import { Button } from "../components/button";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { EmptyState, Feedback, LoadingState } from "../components/feedback";
import { Input, Select } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { Pagination } from "../components/pagination";
import { CatalogueError } from "../catalogue/errors";
import { profileWhatsappContactHref, whatsappContactHref } from "../orders/whatsapp-contact";
import { getCustomersAdapter, type CustomersAdapter } from "./adapter";
import type { CustomerAssociationCorrection, CustomerAssociationCorrectionResult, CustomerCorrectionTarget, CustomerDetail } from "./types";
import { customerReadsUnavailable, formatCustomerDate, formatCustomerMoney, purchaseClassification } from "./presentation";

const pageSize = 20;
const targetPageSize = 20;
const reasons: Array<{ value: CustomerAssociationCorrection["reasonCode"]; label: string }> = [
  { value: "INCORRECT_ASSOCIATION", label: "Incorrect association" }, { value: "SHARED_CONTACT", label: "Shared contact details" },
  { value: "CUSTOMER_REQUEST", label: "Customer request" }, { value: "OPERATOR_REVIEW", label: "Operator review" },
];

export function CustomerDetailPage({ customerId, adapter: initialAdapter }: { customerId: string; adapter?: CustomersAdapter }) {
  const [adapter, setAdapter] = useState<CustomersAdapter | null>(initialAdapter ?? null);
  const [data, setData] = useState<CustomerDetail | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const [selectedOrder, setSelectedOrder] = useState<CustomerDetail["orders"][number] | null>(null);
  const [mode, setMode] = useState<"move" | "separate">("move");
  const [targetQuery, setTargetQuery] = useState("");
  const [targets, setTargets] = useState<CustomerCorrectionTarget[]>([]);
  const [targetTotal, setTargetTotal] = useState(0);
  const [targetPage, setTargetPage] = useState(1);
  const [targetStatus, setTargetStatus] = useState<"idle" | "loading" | "ready" | "empty" | "error">("idle");
  const [targetRetry, setTargetRetry] = useState(0);
  const [targetId, setTargetId] = useState("");
  const [reasonCode, setReasonCode] = useState<CustomerAssociationCorrection["reasonCode"] | "">("");
  const [saving, setSaving] = useState(false);
  const [correctionError, setCorrectionError] = useState("");
  const [correctionNotice, setCorrectionNotice] = useState("");
  const [correctionResult, setCorrectionResult] = useState<CustomerAssociationCorrectionResult | null>(null);
  const sequence = useRef(0);
  const targetSequence = useRef(0);

  useEffect(() => { if (!adapter) void getCustomersAdapter().then(setAdapter).catch(setError); }, [adapter]);
  const load = useCallback(async () => {
    if (!adapter) return;
    const requestId = ++sequence.current;
    setLoading(true); setError(null);
    try {
      const result = await adapter.detail(customerId, page, pageSize);
      if (requestId === sequence.current) {
        if (page > 1 && (page - 1) * pageSize >= result.orderHistory.total) {
          setPage(Math.max(1, Math.ceil(result.orderHistory.total / pageSize)));
        } else setData(result);
      }
    } catch (cause) { if (requestId === sequence.current) setError(cause); }
    finally { if (requestId === sequence.current) setLoading(false); }
  }, [adapter, customerId, page, retry]);
  useEffect(() => { void load(); return () => { sequence.current += 1; }; }, [load]);

  useEffect(() => {
    if (!adapter || !selectedOrder || mode !== "move") return;
    let active = true;
    const requestId = ++targetSequence.current;
    setTargetStatus("loading");
    const timer = window.setTimeout(() => void adapter.correctionTargets(targetPage, targetPageSize, targetQuery.slice(0, 120).trim(), customerId).then(result => {
      if (!active || requestId !== targetSequence.current) return;
      if (targetPage > 1 && (targetPage - 1) * targetPageSize >= result.total) {
        setTargetPage(Math.max(1, Math.ceil(result.total / targetPageSize)));
        return;
      }
      const visibleTargets = result.data.filter(customer => customer.id !== customerId);
      setTargets(visibleTargets); setTargetTotal(result.total); setTargetStatus(visibleTargets.length ? "ready" : "empty");
      if (!visibleTargets.some(customer => customer.id === targetId)) setTargetId("");
    }).catch(() => {
      if (active && requestId === targetSequence.current) { setTargets([]); setTargetTotal(0); setTargetId(""); setTargetStatus("error"); }
    }), targetQuery ? 250 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [adapter, customerId, mode, selectedOrder, targetPage, targetQuery, targetRetry]);

  const unavailable = customerReadsUnavailable(error);
  const correctionStale = error instanceof CatalogueError && error.code === "CUSTOMER_ASSOCIATION_STALE";
  const expectedOrderlessProfile = Boolean(correctionResult && correctionResult.previousCustomerId === customerId && error instanceof CatalogueError && error.status === 404 && error.code === "CUSTOMER_NOT_FOUND");
  const selectedTargetIsCurrent = targetStatus === "ready" && targets.some(customer => customer.id === targetId);
  async function saveCorrection() {
    if (!adapter || !selectedOrder || !reasonCode || (mode === "move" && !selectedTargetIsCurrent)) return;
    setSaving(true); setCorrectionError(""); setCorrectionNotice(""); setCorrectionResult(null);
    const order = selectedOrder;
    const correction: CustomerAssociationCorrection = {
      expectedCustomerId: customerId,
      ...(mode === "move" ? { targetCustomerId: targetId } : { action: "create_separate_profile" as const }),
      reasonCode,
    };
    try {
      const result = await adapter.correctAssociation(order.orderReference, correction);
      setCorrectionResult(result);
      setSelectedOrder(null); setTargetId(""); setTargets([]); setTargetTotal(0); setTargetStatus("idle"); setTargetQuery(""); setTargetPage(1); setReasonCode("");
      setRetry(value => value + 1);
    } catch (cause) {
      if (cause instanceof CatalogueError && cause.status === 409) {
        setSelectedOrder(null);
        setCorrectionError("");
        setCorrectionNotice("This order's customer association changed while you were viewing it. The latest history is being refreshed; review it before making another correction.");
        setRetry(value => value + 1);
      } else setCorrectionError("The correction could not be saved. Review the selected order and reason, then try again.");
    } finally { setSaving(false); }
  }

  return <AdminShell>
    <PageHeader eyebrow="Commerce · Customers" title={data?.displayName ?? "Customer record"} description="Internal operational record assembled from guest orders. It does not confirm a verified personal identity." actions={<Link className="inline-flex min-h-11 items-center text-small underline" href="/customers">Back to customers</Link>} />
    {unavailable && <Feedback title="Customer records are not ready yet">Customer records will be available after reconciliation is complete and customer reads are enabled. No customer data is being shown.</Feedback>}
    {correctionResult && <section className="my-4 rounded-card border border-success bg-surface p-4" role="status" aria-live="polite">
      <p className="m-0 font-semibold">Customer association updated for order {correctionResult.orderReference}. Contact and financial records were left unchanged.</p>
      <div className="mt-2 flex flex-wrap gap-4"><Link className="min-h-11 inline-flex items-center underline" href={`/customers/${encodeURIComponent(correctionResult.customerId)}`}>Open resulting customer record</Link><Link className="min-h-11 inline-flex items-center underline" href="/customers">Back to customers</Link></div>
    </section>}
    {correctionNotice && <p className="my-3 text-small" role="status" aria-live="polite">{correctionNotice}</p>}
    {expectedOrderlessProfile && <Feedback title="This customer profile has no associated orders now">The order was moved successfully. This profile remains available as a correction destination.</Feedback>}
    {error !== null && !unavailable && !expectedOrderlessProfile && <Feedback title={correctionStale ? "Customer association changed" : "Customer record couldn't be loaded"} action={<Button variant="quiet" onClick={() => setRetry(value => value + 1)}>Refresh</Button>}>{correctionStale ? "The latest association is being loaded from the owner API." : "Check the connection and retry. Customer records are available only through the authenticated owner service."}</Feedback>}
    {loading && !error && <LoadingState label="Loading customer record" />}
    {!loading && !error && data && <>
      <section className="grid gap-3 rounded-card border border-border bg-surface p-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Customer profile and metrics">
        <div><p className="text-caption text-text-muted">Profile email</p><p className="break-all">{data.email || "Not provided"}</p></div><div><p className="text-caption text-text-muted">Profile phone</p><p className="break-all">{data.phone || "Not provided"}</p></div>
        <div><p className="text-caption text-text-muted">Stored profile WhatsApp</p><p className="break-all">{data.whatsappNumber || "Not provided"}</p></div><div><p className="text-caption text-text-muted">Purchase classification</p><p>{purchaseClassification(data.paidOrderCount, data.returningCustomer)}</p></div>
        <div><p className="text-caption text-text-muted">First order</p><p>{formatCustomerDate(data.firstOrderAt)}</p></div><div><p className="text-caption text-text-muted">Most recent order</p><p>{formatCustomerDate(data.mostRecentOrderAt)}</p></div>
        <div><p className="text-caption text-text-muted">Placed orders · successful paid</p><p>{data.orderCount} · {data.paidOrderCount}</p></div><div><p className="text-caption text-text-muted">Lifetime net product spend</p><p>{formatCustomerMoney(data.netProductSpendKobo)}</p></div>
      </section>
      <p className="my-3 text-caption text-text-muted">Net product spending excludes delivery charges and reflects confirmed payment and refund evidence. Historical chargeback accounting has documented limitations.</p>
      {profileWhatsappContactHref(data.whatsappNumber) && <a className="mb-6 inline-flex min-h-11 items-center rounded-pill border border-border px-4 text-small underline focus-visible:outline-2 focus-visible:outline-offset-2" target="_blank" rel="noreferrer" href={profileWhatsappContactHref(data.whatsappNumber)!}>General contact via stored profile WhatsApp</a>}
      <div className="mt-7 flex flex-wrap items-end justify-between gap-2"><div><h2 className="m-0 font-display text-title font-normal">Order history</h2><p className="text-caption text-text-muted">Order contacts are snapshots from each order. Profile contacts were set when this record was created.</p></div><span className="text-caption text-text-muted">{data.orderHistory.total} {data.orderHistory.total === 1 ? "order" : "orders"}</span></div>
      {data.orders.length === 0 && <EmptyState title="No associated orders">No order history is currently associated with this customer record.</EmptyState>}
      <div className="mt-3 grid gap-3 lg:grid-cols-2">{data.orders.map(order => {
        const whatsappHref = whatsappContactHref({ orderReference: order.orderReference, orderStatus: order.orderStatus, productPaymentStatus: order.productPaymentStatus, fulfilmentStatus: order.fulfilmentStatus, customer: { name: order.customerName, whatsapp: order.customerWhatsapp } });
        return <article key={order.orderReference} className="rounded-card border border-border bg-surface p-4">
          <div className="flex flex-wrap items-start justify-between gap-2"><div><Link className="break-all font-semibold underline" href={`/orders/${encodeURIComponent(order.orderReference)}`}>{order.orderReference}</Link><p className="mt-1 text-caption text-text-muted">{formatCustomerDate(order.createdAt)}</p></div><Button variant="secondary" onClick={() => { targetSequence.current += 1; setCorrectionResult(null); setCorrectionError(""); setCorrectionNotice(""); setSelectedOrder(order); setMode("move"); setReasonCode(""); setTargetId(""); setTargets([]); setTargetTotal(0); setTargetStatus("loading"); setTargetPage(1); setTargetQuery(""); }}>Correct association</Button></div>
          <dl className="mt-4 grid gap-2 text-small sm:grid-cols-2"><div><dt className="text-caption text-text-muted">Order status</dt><dd>{order.orderStatus.replaceAll("_", " ")}</dd></div><div><dt className="text-caption text-text-muted">Product payment</dt><dd>{order.productPaymentStatus.replaceAll("_", " ")}</dd></div><div><dt className="text-caption text-text-muted">Fulfilment</dt><dd>{order.fulfilmentStatus.replaceAll("_", " ")}</dd></div><div><dt className="text-caption text-text-muted">Product total</dt><dd>{formatCustomerMoney(order.productTotalKobo)}</dd></div><div><dt className="text-caption text-text-muted">Order name</dt><dd>{order.customerName}</dd></div><div><dt className="text-caption text-text-muted">Order email</dt><dd className="break-all">{order.customerEmail}</dd></div><div><dt className="text-caption text-text-muted">Order phone</dt><dd className="break-all">{order.customerPhone}</dd></div><div><dt className="text-caption text-text-muted">Order WhatsApp</dt><dd className="break-all">{order.customerWhatsapp || "Not provided for this order"}</dd></div></dl>
          <div className="mt-2 flex flex-wrap gap-4">{whatsappHref ? <a className="inline-flex min-h-11 items-center text-small underline" href={whatsappHref} target="_blank" rel="noreferrer">Contact about this order via WhatsApp</a> : <span className="min-h-11 content-center text-caption text-text-muted">No WhatsApp number was provided for this order.</span>}<Link className="inline-flex min-h-11 items-center text-small underline" href={`/orders/${encodeURIComponent(order.orderReference)}`}>Open order detail</Link></div>
        </article>;
      })}</div>
      {data.orderHistory.total > 0 && <Pagination page={page} busy={loading} canPrevious={page > 1} canNext={page * pageSize < data.orderHistory.total} onPrevious={() => setPage(value => Math.max(1, value - 1))} onNext={() => setPage(value => value + 1)} label="Customer order history pages" />}
    </>}
    <ConfirmationDialog open={Boolean(selectedOrder) && !loading && error === null} title="Correct customer association" description="This changes only which customer record the order is associated with. The original order contact snapshots and all payment, refund, delivery and fulfilment records remain unchanged." confirmLabel="Confirm correction" cancelLabel="Cancel" pending={saving} confirmDisabled={!reasonCode || mode === "move" && !selectedTargetIsCurrent} onCancel={() => setSelectedOrder(null)} onConfirm={() => void saveCorrection()}>
      {selectedOrder && <div className="mt-4 grid gap-4">
        <p className="m-0 text-small">Order <strong>{selectedOrder.orderReference}</strong></p>
        <Select id="association-action" label="Correction" disabled={saving} value={mode} onChange={event => { targetSequence.current += 1; setMode(event.target.value as "move" | "separate"); setTargetId(""); setTargets([]); setTargetTotal(0); setTargetPage(1); setTargetStatus(event.target.value === "move" ? "loading" : "idle"); setCorrectionError(""); }}><option value="move">Move to an existing customer record</option><option value="separate">Create a separate profile</option></Select>
        {mode === "move" && <>
          <Input id="association-search" label="Find customer record" maxLength={120} disabled={saving} value={targetQuery} onChange={event => { targetSequence.current += 1; setTargetQuery(event.target.value.slice(0, 120)); setTargetPage(1); setTargetId(""); setTargets([]); setTargetTotal(0); setTargetStatus("loading"); setCorrectionError(""); }} hint="Search by display name or contact details." />
          {targetStatus === "loading" && <p className="m-0 text-small" role="status" aria-live="polite">Loading destination customers…</p>}
          {targetStatus === "error" && <><p className="m-0 text-small text-danger" role="alert">Destination customers could not be loaded.</p><Button variant="quiet" disabled={saving} onClick={() => { targetSequence.current += 1; setTargetId(""); setTargets([]); setTargetStatus("loading"); setCorrectionError(""); setTargetRetry(value => value + 1); }}>Retry destination search</Button></>}
          {targetStatus === "empty" && <p className="m-0 text-small" role="status">No other customer records match this search.</p>}
          {targetStatus === "ready" && <Select id="association-target" label="Destination customer" disabled={saving} required value={targetId} onChange={event => { setTargetId(event.target.value); setCorrectionError(""); }}><option value="">Choose a customer record</option>{targets.map(target => <option key={target.id} value={target.id}>{target.displayName} · {target.email} · {target.phone} · #{target.id.slice(-8)}</option>)}</Select>}
          {targetStatus === "ready" && targetTotal > targetPageSize && <Pagination page={targetPage} busy={saving} canPrevious={targetPage > 1} canNext={targetPage * targetPageSize < targetTotal} onPrevious={() => { targetSequence.current += 1; setTargetId(""); setTargets([]); setTargetStatus("loading"); setTargetPage(value => Math.max(1, value - 1)); setCorrectionError(""); }} onNext={() => { targetSequence.current += 1; setTargetId(""); setTargets([]); setTargetStatus("loading"); setTargetPage(value => value + 1); setCorrectionError(""); }} label="Destination customer pages" />}
        </>}
        <Select id="association-reason" label="Reason for correction" required disabled={saving} value={reasonCode} onChange={event => { setReasonCode(event.target.value as CustomerAssociationCorrection["reasonCode"] | ""); setCorrectionError(""); }}><option value="">Choose a reason</option>{reasons.map(reason => <option key={reason.value} value={reason.value}>{reason.label}</option>)}</Select>
        <p className="m-0 text-caption text-text-muted">Confirming will write an audited association change. If the order changed, the latest record will be refreshed and no automatic retry will occur.</p>
        {correctionError && <p className="m-0 text-small text-danger" role="alert" aria-live="assertive">{correctionError}</p>}
      </div>}
    </ConfirmationDialog>
  </AdminShell>;
}
