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
import type { CustomerAssociationCorrection, CustomerDetail, CustomerSummary } from "./types";
import { customerReadsUnavailable, formatCustomerDate, formatCustomerMoney, purchaseClassification } from "./presentation";

const pageSize = 20;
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
  const [targets, setTargets] = useState<CustomerSummary[]>([]);
  const [targetId, setTargetId] = useState("");
  const [reasonCode, setReasonCode] = useState<CustomerAssociationCorrection["reasonCode"] | "">("");
  const [saving, setSaving] = useState(false);
  const [correctionMessage, setCorrectionMessage] = useState("");
  const sequence = useRef(0);

  useEffect(() => { if (!adapter) void getCustomersAdapter().then(setAdapter).catch(setError); }, [adapter]);
  const load = useCallback(async () => {
    if (!adapter) return;
    const requestId = ++sequence.current;
    setLoading(true); setError(null);
    try {
      const result = await adapter.detail(customerId, page, pageSize);
      if (requestId === sequence.current) {
        if (result.orderHistory.total === 0 && page > 1) setPage(1);
        else setData(result);
      }
    } catch (cause) { if (requestId === sequence.current) setError(cause); }
    finally { if (requestId === sequence.current) setLoading(false); }
  }, [adapter, customerId, page, retry]);
  useEffect(() => { void load(); return () => { sequence.current += 1; }; }, [load]);

  useEffect(() => {
    if (!adapter || !selectedOrder || mode !== "move") return;
    let active = true;
    const timer = window.setTimeout(() => void adapter.list(1, 50, targetQuery.slice(0, 120).trim()).then(result => {
      if (active) setTargets(result.data.filter(customer => customer.id !== customerId));
    }).catch(() => { if (active) setTargets([]); }), targetQuery ? 250 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [adapter, customerId, mode, selectedOrder, targetQuery]);

  const unavailable = customerReadsUnavailable(error);
  const correctionStale = error instanceof CatalogueError && error.code === "CUSTOMER_ASSOCIATION_STALE";
  async function saveCorrection() {
    if (!adapter || !selectedOrder || !reasonCode || (mode === "move" && !targetId)) return;
    setSaving(true); setCorrectionMessage("");
    const order = selectedOrder;
    const correction: CustomerAssociationCorrection = {
      expectedCustomerId: customerId,
      ...(mode === "move" ? { targetCustomerId: targetId } : { action: "create_separate_profile" as const }),
      reasonCode,
    };
    try {
      await adapter.correctAssociation(order.orderReference, correction);
      setCorrectionMessage(`Customer association updated for order ${order.orderReference}. Contact and financial records were left unchanged.`);
      setSelectedOrder(null); setTargetId(""); setTargetQuery(""); setReasonCode("");
      setRetry(value => value + 1);
    } catch (cause) {
      if (cause instanceof CatalogueError && cause.status === 409) {
        setSelectedOrder(null);
        setCorrectionMessage("This order's customer association changed while you were viewing it. The latest history is being refreshed; review it before making another correction.");
        setRetry(value => value + 1);
      } else setCorrectionMessage("The correction could not be saved. Review the selected order and reason, then try again.");
    } finally { setSaving(false); }
  }

  return <AdminShell>
    <PageHeader eyebrow="Commerce · Customers" title={data?.displayName ?? "Customer record"} description="Internal operational record assembled from guest orders. It does not confirm a verified personal identity." actions={<Link className="inline-flex min-h-11 items-center text-small underline" href="/customers">Back to customers</Link>} />
    {unavailable && <Feedback title="Customer records are not ready yet">Customer records will be available after reconciliation is complete and customer reads are enabled. No customer data is being shown.</Feedback>}
    {error !== null && !unavailable && <Feedback title={correctionStale ? "Customer association changed" : "Customer record couldn't be loaded"} action={<Button variant="quiet" onClick={() => setRetry(value => value + 1)}>Refresh</Button>}>{correctionStale ? "The latest association is being loaded from the owner API." : "Check the connection and retry. Customer records are available only through the authenticated owner service."}</Feedback>}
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
          <div className="flex flex-wrap items-start justify-between gap-2"><div><Link className="break-all font-semibold underline" href={`/orders/${encodeURIComponent(order.orderReference)}`}>{order.orderReference}</Link><p className="mt-1 text-caption text-text-muted">{formatCustomerDate(order.createdAt)}</p></div><Button variant="secondary" onClick={() => { setSelectedOrder(order); setCorrectionMessage(""); setMode("move"); setReasonCode(""); setTargetId(""); setTargetQuery(""); }}>Correct association</Button></div>
          <dl className="mt-4 grid gap-2 text-small sm:grid-cols-2"><div><dt className="text-caption text-text-muted">Order status</dt><dd>{order.orderStatus.replaceAll("_", " ")}</dd></div><div><dt className="text-caption text-text-muted">Product payment</dt><dd>{order.productPaymentStatus.replaceAll("_", " ")}</dd></div><div><dt className="text-caption text-text-muted">Fulfilment</dt><dd>{order.fulfilmentStatus.replaceAll("_", " ")}</dd></div><div><dt className="text-caption text-text-muted">Product total</dt><dd>{formatCustomerMoney(order.productTotalKobo)}</dd></div><div><dt className="text-caption text-text-muted">Order name</dt><dd>{order.customerName}</dd></div><div><dt className="text-caption text-text-muted">Order email</dt><dd className="break-all">{order.customerEmail}</dd></div><div><dt className="text-caption text-text-muted">Order phone</dt><dd className="break-all">{order.customerPhone}</dd></div><div><dt className="text-caption text-text-muted">Order WhatsApp</dt><dd className="break-all">{order.customerWhatsapp || "Not provided for this order"}</dd></div></dl>
          <div className="mt-2 flex flex-wrap gap-4">{whatsappHref ? <a className="inline-flex min-h-11 items-center text-small underline" href={whatsappHref} target="_blank" rel="noreferrer">Contact about this order via WhatsApp</a> : <span className="min-h-11 content-center text-caption text-text-muted">No WhatsApp number was provided for this order.</span>}<Link className="inline-flex min-h-11 items-center text-small underline" href={`/orders/${encodeURIComponent(order.orderReference)}`}>Open order detail</Link></div>
        </article>;
      })}</div>
      {data.orderHistory.total > 0 && <Pagination page={page} busy={loading} canPrevious={page > 1} canNext={page * pageSize < data.orderHistory.total} onPrevious={() => setPage(value => Math.max(1, value - 1))} onNext={() => setPage(value => value + 1)} label="Customer order history pages" />}
      {correctionMessage && <p role="status" className="mt-3 text-small">{correctionMessage}</p>}
    </>}
    <ConfirmationDialog open={Boolean(selectedOrder) && !loading && error === null} title="Correct customer association" description="This changes only which customer record the order is associated with. The original order contact snapshots and all payment, refund, delivery and fulfilment records remain unchanged." confirmLabel="Confirm correction" cancelLabel="Cancel" pending={saving} confirmDisabled={!reasonCode || mode === "move" && !targetId} onCancel={() => setSelectedOrder(null)} onConfirm={() => void saveCorrection()}>
      {selectedOrder && <div className="mt-4 grid gap-4">
        <p className="m-0 text-small">Order <strong>{selectedOrder.orderReference}</strong></p>
        <Select id="association-action" label="Correction" value={mode} onChange={event => { setMode(event.target.value as "move" | "separate"); setTargetId(""); }}><option value="move">Move to an existing customer record</option><option value="separate">Create a separate profile</option></Select>
        {mode === "move" && <><Input id="association-search" label="Find customer record" maxLength={120} value={targetQuery} onChange={event => setTargetQuery(event.target.value.slice(0, 120))} hint="Search by display name or contact details." /><Select id="association-target" label="Destination customer" required value={targetId} onChange={event => setTargetId(event.target.value)}><option value="">Choose a customer record</option>{targets.map(target => <option key={target.id} value={target.id}>{target.displayName} · {target.email}</option>)}</Select></>}
        <Select id="association-reason" label="Reason for correction" required value={reasonCode} onChange={event => setReasonCode(event.target.value as CustomerAssociationCorrection["reasonCode"] | "")}><option value="">Choose a reason</option>{reasons.map(reason => <option key={reason.value} value={reason.value}>{reason.label}</option>)}</Select>
        <p className="m-0 text-caption text-text-muted">Confirming will write an audited association change. If the order changed, the latest record will be refreshed and no automatic retry will occur.</p>
      </div>}
    </ConfirmationDialog>
  </AdminShell>;
}
