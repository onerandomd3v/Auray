"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminShell } from "../components/admin-shell";
import { Button } from "../components/button";
import { EmptyState, Feedback, LoadingState } from "../components/feedback";
import { PageHeader } from "../components/page-header";
import { Pagination } from "../components/pagination";
import { SearchInput } from "../components/form-field";
import { getCustomersAdapter, type CustomersAdapter } from "./adapter";
import type { CustomerPage } from "./types";
import { customerReadsUnavailable, formatCustomerDate, formatCustomerMoney, purchaseClassification } from "./presentation";

const pageSize = 25;

export function CustomersPage({ adapter: initialAdapter }: { adapter?: CustomersAdapter } = {}) {
  const [adapter, setAdapter] = useState<CustomersAdapter | null>(initialAdapter ?? null);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CustomerPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const sequence = useRef(0);

  useEffect(() => { if (!adapter) void getCustomersAdapter().then(setAdapter).catch(setError); }, [adapter]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const bounded = input.slice(0, 120).trim();
      if (bounded !== query) { setQuery(bounded); setPage(1); setData(null); setLoading(true); setError(null); }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [input, query]);

  const load = useCallback(async () => {
    if (!adapter) return;
    const requestId = ++sequence.current;
    setLoading(true); setError(null);
    try {
      const result = await adapter.list(page, pageSize, query);
      if (requestId === sequence.current) {
        if (page > 1 && (page - 1) * pageSize >= result.total) setPage(Math.max(1, Math.ceil(result.total / pageSize)));
        else setData(result);
      }
    } catch (reason) { if (requestId === sequence.current) setError(reason); }
    finally { if (requestId === sequence.current) setLoading(false); }
  }, [adapter, page, query, retry]);
  useEffect(() => { void load(); return () => { sequence.current += 1; }; }, [load]);

  const unavailable = customerReadsUnavailable(error);
  return <AdminShell>
    <PageHeader eyebrow="Commerce" title="Customers" description="Internal guest-order records for owner operations. These records do not verify a person's identity." />
    <div className="mb-5 max-w-xl"><SearchInput id="customer-search" label="Search customers" hint="Search by name, email, phone or WhatsApp number." maxLength={120} value={input} onChange={event => setInput(event.target.value.slice(0, 120))} /></div>
    {!adapter && !error && <LoadingState label="Loading customer workspace" />}
    {unavailable && <Feedback title="Customer records are not ready yet">Customer records will be available after reconciliation is complete and customer reads are enabled. No customer data is being shown.</Feedback>}
    {error !== null && !unavailable && <Feedback title="Customers couldn't be loaded" action={<Button variant="quiet" onClick={() => setRetry(value => value + 1)}>Try again</Button>}>Check the connection and retry. Customer records are available only through the authenticated owner service.</Feedback>}
    {loading && adapter && error === null && <LoadingState label="Loading customers" />}
    {!loading && error === null && data?.total === 0 && <EmptyState title={query ? "No matching customers" : "No customer records"}>{query ? "Try a different name or contact search." : "Customer profiles will appear here when associated orders are available."}</EmptyState>}
    {!loading && error === null && data && data.total > 0 && <>
      <p className="mb-3 text-caption text-text-muted" aria-live="polite">{data.total} {data.total === 1 ? "customer record" : "customer records"}</p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data.data.map(customer => <article key={customer.id} className="rounded-card border border-border bg-surface p-4">
          <div className="flex flex-wrap items-start justify-between gap-2"><h2 className="m-0 text-title font-semibold">{customer.displayName}</h2><span className="rounded-pill bg-surface-muted px-2 py-1 text-caption">{purchaseClassification(customer.paidOrderCount, customer.returningCustomer)}</span></div>
          <dl className="mt-4 grid gap-3 text-small sm:grid-cols-2"><div><dt className="text-caption text-text-muted">Email</dt><dd className="break-all">{customer.email || "Not provided"}</dd></div><div><dt className="text-caption text-text-muted">Phone</dt><dd className="break-all">{customer.phone || "Not provided"}</dd></div><div><dt className="text-caption text-text-muted">WhatsApp profile contact</dt><dd className="break-all">{customer.whatsappNumber || "Not provided"}</dd></div><div><dt className="text-caption text-text-muted">Orders · successful paid</dt><dd>{customer.orderCount} · {customer.paidOrderCount}</dd></div><div><dt className="text-caption text-text-muted">First order</dt><dd>{formatCustomerDate(customer.firstOrderAt)}</dd></div><div><dt className="text-caption text-text-muted">Most recent order</dt><dd>{formatCustomerDate(customer.mostRecentOrderAt)}</dd></div></dl>
          <p className="mt-4 border-t border-border pt-3 text-small font-semibold">Net product spend · {formatCustomerMoney(customer.netProductSpendKobo)}</p>
          <p className="mt-1 text-caption text-text-muted">Excludes delivery; based on confirmed payment and refund evidence.</p>
          <Link className="mt-3 inline-flex min-h-11 items-center text-small underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2" href={`/customers/${encodeURIComponent(customer.id)}`}>Open customer record<span className="sr-only"> for {customer.displayName}</span></Link>
        </article>)}
      </div>
      <Pagination page={page} busy={loading} canPrevious={page > 1} canNext={page * pageSize < data.total} onPrevious={() => setPage(value => Math.max(1, value - 1))} onNext={() => setPage(value => value + 1)} label="Customer pages" />
    </>}
  </AdminShell>;
}
