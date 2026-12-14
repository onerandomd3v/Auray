"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminShell } from "../components/admin-shell";
import { Button } from "../components/button";
import { EmptyState, Feedback, LoadingState } from "../components/feedback";
import { PageHeader } from "../components/page-header";
import { Pagination } from "../components/pagination";
import { WhatsAppContact } from "./whatsapp-contact";
import { getFulfilmentAdapter, type FulfilmentQueueAdapter } from "./fulfilment-adapter";
import type { FulfilmentQueuePage, FulfilmentQueueStatus } from "./types";
import { formatNaira, formatOrderDate, statusLabel } from "./presentation";

const pageSize = 20;
const stages: Array<{ status: FulfilmentQueueStatus; label: string }> = [
  { status: "unfulfilled", label: "Awaiting processing" }, { status: "processing", label: "Processing" },
  { status: "dispatched", label: "Dispatched" }, { status: "delivered", label: "Delivered" }, { status: "returned", label: "Returned" },
];

export function FulfilmentPage({ adapter: initialAdapter }: { adapter?: FulfilmentQueueAdapter } = {}) {
  const [adapter, setAdapter] = useState<FulfilmentQueueAdapter | null>(initialAdapter ?? null);
  const [stage, setStage] = useState<FulfilmentQueueStatus>("unfulfilled");
  const [pageNumber, setPageNumber] = useState(1);
  const [data, setData] = useState<FulfilmentQueuePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const sequence = useRef(0);
  useEffect(() => { if (!adapter) void getFulfilmentAdapter().then(setAdapter).catch(setError); }, [adapter]);
  const load = useCallback(async () => {
    if (!adapter) return;
    const id = ++sequence.current;
    setLoading(true); setError(null);
    try {
      const result = await adapter.list(stage, pageNumber, pageSize);
      if (id === sequence.current) {
        if (result.total === 0 && pageNumber > 1) setPageNumber(1);
        else setData(result);
      }
    }
    catch (reason) { if (id === sequence.current) setError(reason); }
    finally { if (id === sequence.current) setLoading(false); }
  }, [adapter, stage, pageNumber, retry]);
  useEffect(() => { void load(); return () => { sequence.current += 1; }; }, [load]);
  const total = data?.total ?? 0;
  return <AdminShell>
    <PageHeader eyebrow="Commerce" title="Fulfilment" description="Work through paid orders and review completed delivery history. Delivery fees are arranged and recorded outside the website." />
    <div className="mb-5 flex gap-2 overflow-x-auto border-b border-border" role="tablist" aria-label="Fulfilment stages">
      {stages.map(({ status, label }) => <button key={status} type="button" role="tab" aria-selected={stage === status} onClick={() => { if (status === stage) return; setStage(status); setPageNumber(1); setData(null); setLoading(true); setError(null); }} className={`min-h-12 shrink-0 border-b-2 px-3 text-small ${stage === status ? "border-text font-semibold" : "border-transparent text-text-muted"}`}>
        {label}{data && <span className="ml-2 rounded-pill bg-surface-muted px-2 py-0.5 text-caption">{data.counts[status]}</span>}
      </button>)}
    </div>
    {!adapter && !error && <LoadingState label="Loading fulfilment workspace" />}
    {error !== null && <Feedback title="Fulfilment queue couldn't be loaded" action={<Button variant="quiet" onClick={() => setRetry(value => value + 1)}>Try again</Button>}>Check the connection and retry. The queue only uses authenticated owner order data.</Feedback>}
    {loading && adapter && error === null && <LoadingState label="Loading fulfilment orders" />}
    {!loading && !error && total === 0 && <EmptyState title={`No ${stages.find(item => item.status === stage)?.label.toLowerCase()} orders`}>Orders will appear here when their verified payment and fulfilment state match this stage.</EmptyState>}
    {!loading && !error && total > 0 && data?.data.length === 0 && <EmptyState title="No orders on this page">The queue changed while you were viewing it. Return to a previous page to continue.</EmptyState>}
    {!loading && !error && data && total > 0 && <>
      <p className="mb-3 text-caption text-text-muted" aria-live="polite">{total} {total === 1 ? "order" : "orders"}</p>
      {data.data.length > 0 && <>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data.data.map(order => <li key={order.orderReference} className="rounded-card border border-border bg-surface p-4">
          <div className="flex items-start justify-between gap-3"><div><Link className="break-all font-semibold underline underline-offset-4" href={`/orders/${encodeURIComponent(order.orderReference)}`}>{order.orderReference}</Link><p className="mt-1 text-caption text-text-muted">{formatOrderDate(order.createdAt)}</p></div><span className="rounded-pill bg-surface-muted px-2 py-1 text-caption">{statusLabel(order.fulfilmentStatus)}</span></div>
          <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 text-small"><div><dt className="text-caption text-text-muted">Customer</dt><dd>{order.customer.name}</dd></div><div><dt className="text-caption text-text-muted">Contact</dt><dd className="break-all">{order.customer.email}</dd></div><div><dt className="text-caption text-text-muted">Location</dt><dd>{order.locality || "Not provided"}</dd></div><div><dt className="text-caption text-text-muted">Items</dt><dd>{order.itemCount}</dd></div><div><dt className="text-caption text-text-muted">Product payment</dt><dd>{statusLabel(order.productPaymentStatus)}</dd></div><div><dt className="text-caption text-text-muted">Delivery payment</dt><dd>{statusLabel(order.deliveryPaymentStatus)}</dd></div></dl>
          <p className="mt-4 border-t border-border pt-3 text-body font-semibold">Product total · {formatNaira(order.productTotalKobo)}</p>
          <div className="mt-2 flex items-center gap-3"><WhatsAppContact order={order} /><Link className="inline-flex min-h-11 items-center text-small underline underline-offset-4" href={`/orders/${encodeURIComponent(order.orderReference)}`}>Open order</Link></div>
        </li>)}
      </ul>
      </>}
      <Pagination page={pageNumber} busy={loading} canPrevious={pageNumber > 1} canNext={pageNumber * pageSize < total} onPrevious={() => { setLoading(true); setPageNumber(value => Math.max(1, value - 1)); }} onNext={() => { setLoading(true); setPageNumber(value => value + 1); }} label="Fulfilment queue pages" />
    </>}
  </AdminShell>;
}
