"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentType, ReactNode, FormEvent } from "react";
import { AdminShell } from "../components/admin-shell";
import { Badge, EmptyState, Feedback, LoadingState, PreviewStatus } from "../components/feedback";
import { SearchInput, SelectField } from "../components/form-field";
import { Button } from "../components/button";
import { DataTable } from "../components/data-table";
import { Pagination } from "../components/pagination";
import { PageHeader } from "../components/page-header";
import { getOrderBadges, badgeTone, formatNaira, formatOrderDate, statusLabel } from "./presentation";
import { useOrdersAdapter } from "./use-orders-adapter";
import type { OrderListItem, OrderPage, OrderQuery, OrderState, ProductPaymentState } from "./types";
import type { OrdersAdapter } from "./adapter";
import { orderApiErrorMessage } from "./errors";

const pageSize = 3;
type ShellComponent = ComponentType<{ children: ReactNode }>;

export function OrdersPage({ adapter: providedAdapter, Shell = AdminShell }: { adapter?: OrdersAdapter; Shell?: ShellComponent } = {}) {
  const integration = useOrdersAdapter();
  const adapter = providedAdapter ?? integration.adapter;
  const adapterError = providedAdapter ? null : integration.error;
  const [query, setQuery] = useState<OrderQuery>({ page: 1, pageSize });
  const [searchDraft, setSearchDraft] = useState("");
  const [orderStatusDraft, setOrderStatusDraft] = useState("");
  const [paymentStatusDraft, setPaymentStatusDraft] = useState("");
  const [page, setPage] = useState<OrderPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const requestSequence = useRef(0);

  const load = useCallback(async () => {
    if (!adapter) return;
    const requestId = ++requestSequence.current;
    setLoading(true); setError(null);
    try {
      const result = await adapter.listOrders(query);
      if (requestId !== requestSequence.current) return;
      setPage(result);
    } catch (reason) {
      if (requestId !== requestSequence.current) return;
      setError(reason);
    } finally {
      if (requestId === requestSequence.current) setLoading(false);
    }
  }, [adapter, query, retry]);
  useEffect(() => {
    void load();
    return () => { requestSequence.current += 1; };
  }, [load]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    requestSequence.current += 1;
    setPage(null);
    setLoading(true);
    setError(null);
    setQuery({ page: 1, pageSize, ...(searchDraft.trim() ? { q: searchDraft.trim() } : {}), ...(orderStatusDraft ? { orderStatus: orderStatusDraft as OrderState } : {}), ...(paymentStatusDraft ? { productPaymentStatus: paymentStatusDraft as ProductPaymentState } : {}) });
  }
  function changePage(pageNumber: number) {
    requestSequence.current += 1;
    setPage(null);
    setLoading(true);
    setError(null);
    setQuery((current) => ({ ...current, page: pageNumber }));
  }
  function retryList() {
    requestSequence.current += 1;
    setLoading(true);
    setError(null);
    setRetry((current) => current + 1);
  }
  const canPrevious = query.page > 1;
  const canNext = Boolean(page && query.page * query.pageSize < page.total);

  return <Shell>
    {integration.isMock && !providedAdapter && <PreviewStatus />}
    <PageHeader eyebrow="Commerce" title="Orders" description="Review order snapshots and separate payment, fulfilment and delivery states." />
    {adapterError !== null && <Feedback title="Order management is unavailable" action={<Button variant="quiet" onClick={integration.retry}>Try again</Button>}>The authenticated owner order service could not be reached. No order data or sample records are available in this build.</Feedback>}
    {!providedAdapter && integration.isLoading && <LoadingState label="Loading orders" />}
    {adapter && <>
      <form className="grid grid-cols-[minmax(180px,1.5fr)_minmax(150px,1fr)_minmax(150px,1fr)_auto] items-end gap-4 py-4 max-lg:grid-cols-2 max-sm:grid-cols-1" onSubmit={applyFilters} aria-label="Filter orders">
        <SearchInput id="order-search" label="Search" placeholder="Reference, customer or email" maxLength={120} value={searchDraft} onChange={(event) => setSearchDraft(event.target.value.slice(0, 120))} />
        <SelectField id="order-status-filter" label="Order status" value={orderStatusDraft} onChange={(event) => setOrderStatusDraft(event.target.value)}>
          <option value="">All statuses</option><option value="pending">Pending</option><option value="confirmed">Confirmed</option><option value="completed">Completed</option><option value="on_hold">On hold</option><option value="cancelled">Cancelled</option>
        </SelectField>
        <SelectField id="payment-status-filter" label="Product payment" value={paymentStatusDraft} onChange={(event) => setPaymentStatusDraft(event.target.value)}>
          <option value="">All states</option><option value="pending">Pending</option><option value="paid">Paid</option><option value="partially_refunded">Partially refunded</option><option value="refund_pending">Refund pending</option><option value="refunded">Refunded</option><option value="failed">Failed</option><option value="cancelled">Cancelled</option><option value="disputed">Disputed</option><option value="underpaid">Underpaid</option><option value="on_hold">On hold</option>
        </SelectField>
        <Button variant="secondary" className="min-w-32 justify-self-start max-[560px]:w-full" type="submit">Apply filters</Button>
      </form>
      {error !== null && <Feedback title="Orders couldn't be loaded" action={<Button variant="quiet" onClick={retryList}>Try again</Button>}>{orderApiErrorMessage(error)}</Feedback>}
      {loading && adapterError === null && <LoadingState label="Loading orders" />}
      {!loading && !error && page?.data.length === 0 && <EmptyState title="No orders found">Try a different search or remove one of the filters.</EmptyState>}
      {!loading && !error && page && page.data.length > 0 && <>
        <p className="text-caption text-text-muted" aria-live="polite">{page.total} {page.total === 1 ? "order" : "orders"}</p>
        <DataTable caption="Orders">
          <thead className="sr-only bg-surface-sunken text-caption text-text-muted md:not-sr-only md:table-header-group"><tr><th className="px-3 py-3 font-normal">Reference / date</th><th className="px-3 py-3 font-normal">Customer</th><th className="px-3 py-3 text-right font-normal">Product total</th><th className="px-3 py-3 font-normal">Statuses</th><th className="px-3 py-3 text-right font-normal">Details</th></tr></thead>
          <tbody>{page.data.map((order) => <OrderRow key={order.orderReference} order={order} />)}</tbody>
        </DataTable>
        <Pagination label="Order pages" page={query.page} busy={loading} canPrevious={canPrevious} canNext={canNext} onPrevious={() => changePage(query.page - 1)} onNext={() => changePage(query.page + 1)} />
      </>}
    </>}
  </Shell>;
}

function OrderRow({ order }: { order: OrderListItem }) {
  return <tr className="block border-b border-border py-3 md:table-row md:py-0">
    <td data-label="Reference / date" className="flex min-w-0 items-center justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><span className="min-w-0"><Link className="break-all font-semibold underline underline-offset-4" href={`/orders/${encodeURIComponent(order.orderReference)}`}>{order.orderReference}</Link><span className="block text-caption text-text-muted">{formatOrderDate(order.createdAt)}</span></span></td>
    <td data-label="Customer" className="flex min-w-0 justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><span className="min-w-0 break-words text-right md:text-left">{order.customer.name}<span className="block break-all text-caption text-text-muted">{order.customer.email}</span></span></td>
    <td data-label="Product total" className="flex justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:text-right md:before:content-none"><span className="text-right">{formatNaira(order.productTotalKobo)}</span></td>
    <td data-label="Statuses" className="flex flex-wrap justify-between gap-2 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><div className="flex min-w-0 flex-wrap justify-end gap-1 md:justify-start">{getOrderBadges(order).map((badge) => <Badge key={badge.label} tone={badgeTone(badge.value)}>{badge.label}: {statusLabel(badge.value)}</Badge>)}</div></td>
    <td data-label="Details" className="flex justify-end py-1.5 text-right md:table-cell md:px-3 md:py-3"><Link className="inline-flex min-h-11 items-center px-2 text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href={`/orders/${encodeURIComponent(order.orderReference)}`}>View order</Link></td>
  </tr>;
}
