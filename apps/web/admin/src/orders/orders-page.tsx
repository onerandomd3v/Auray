"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentType, ReactNode, FormEvent } from "react";
import { AdminShell } from "../components/admin-shell";
import { Badge, EmptyState, Feedback, LoadingState } from "../components/feedback";
import { SearchInput } from "../components/form-field";
import { Button } from "../components/button";
import { FilterSelect } from "../components/filter-select";
import { DataTable } from "../components/data-table";
import { Pagination } from "../components/pagination";
import { PageHeader } from "../components/page-header";
import { getOrderBadges, badgeTone, formatNaira, formatOrderDate, statusLabel } from "./presentation";
import { useOrdersAdapter } from "./use-orders-adapter";
import type { OrderListItem, OrderPage, OrderQuery, OrderState, ProductPaymentState } from "./types";
import type { OrdersAdapter } from "./adapter";
import { orderApiErrorMessage } from "./errors";
import { CircleDot, CreditCard, ListFilter, MessageCircle, X } from "lucide-react";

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
  function clearFilter(key: "q" | "orderStatus" | "productPaymentStatus") {
    const draftSetter = key === "q" ? setSearchDraft : key === "orderStatus" ? setOrderStatusDraft : setPaymentStatusDraft;
    draftSetter("");
    setPage(null);
    setLoading(true);
    setError(null);
    setQuery((current) => ({ ...current, page: 1, [key]: undefined }));
  }
  const canPrevious = query.page > 1;
  const canNext = Boolean(page && query.page * query.pageSize < page.total);

  return <Shell>
    <PageHeader eyebrow="Commerce" title="Orders" description="Review order snapshots and separate payment, fulfilment and delivery states." />
    {adapterError !== null && <Feedback title="Order management is unavailable" action={<Button variant="quiet" onClick={integration.retry}>Try again</Button>}>The authenticated owner order service could not be reached. No order data or sample records are available in this build.</Feedback>}
    {!providedAdapter && integration.isLoading && <LoadingState label="Loading orders" />}
    {adapter && <>
      <form className="sticky top-[76px] z-20 -mx-5 grid grid-cols-[minmax(180px,1.5fr)_minmax(150px,1fr)_minmax(150px,1fr)_auto] items-end gap-4 border-b border-border bg-surface px-5 py-4 max-lg:top-[76px] max-lg:grid-cols-2 max-sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] max-sm:gap-2 sm:max-lg:-mx-8 sm:max-lg:px-8 lg:static lg:z-auto lg:mx-0 lg:border-0 lg:px-0" onSubmit={applyFilters} aria-label="Filter orders">
        <SearchInput id="order-search" label="Search" placeholder="Reference, customer or email" maxLength={120} value={searchDraft} onChange={(event) => setSearchDraft(event.target.value.slice(0, 120))} />
        <FilterSelect id="order-status-filter" label="Order status" value={orderStatusDraft} onChange={setOrderStatusDraft} mobileIcon={<CircleDot aria-hidden="true" size={17} />} options={[
          { value: "", label: "All statuses" }, { value: "pending", label: "Pending" }, { value: "confirmed", label: "Confirmed" }, { value: "completed", label: "Completed" }, { value: "on_hold", label: "On hold" }, { value: "cancelled", label: "Cancelled" },
        ]} />
        <FilterSelect id="payment-status-filter" label="Product payment" value={paymentStatusDraft} onChange={setPaymentStatusDraft} mobileIcon={<CreditCard aria-hidden="true" size={17} />} options={[
          { value: "", label: "All states" }, { value: "pending", label: "Pending" }, { value: "paid", label: "Paid" }, { value: "partially_refunded", label: "Partially refunded" }, { value: "refund_pending", label: "Refund pending" }, { value: "refunded", label: "Refunded" }, { value: "failed", label: "Failed" }, { value: "cancelled", label: "Cancelled" }, { value: "disputed", label: "Disputed" }, { value: "underpaid", label: "Underpaid" }, { value: "on_hold", label: "On hold" },
        ]} />
        <Button variant="secondary" aria-label="Apply filters" className="min-w-32 justify-self-start max-[560px]:w-full max-sm:size-11 max-sm:min-h-11 max-sm:min-w-11 max-sm:gap-0 max-sm:justify-center max-sm:px-0" type="submit"><ListFilter aria-hidden="true" size={16} /><span className="max-sm:sr-only">Apply filters</span></Button>
      </form>
      {(query.q || query.orderStatus || query.productPaymentStatus) && <div className="-mt-2 mb-5 flex flex-wrap gap-2" aria-label="Active filters">
        {query.q && <Button variant="secondary" className="px-3" onClick={() => clearFilter("q")}>Search: {query.q}<X aria-hidden="true" size={14} /></Button>}
        {query.orderStatus && <Button variant="secondary" className="px-3" onClick={() => clearFilter("orderStatus")}>Order: {statusLabel(query.orderStatus)}<X aria-hidden="true" size={14} /></Button>}
        {query.productPaymentStatus && <Button variant="secondary" className="px-3" onClick={() => clearFilter("productPaymentStatus")}>Payment: {statusLabel(query.productPaymentStatus)}<X aria-hidden="true" size={14} /></Button>}
      </div>}
      {error !== null && <Feedback title="Orders couldn't be loaded" action={<Button variant="quiet" onClick={retryList}>Try again</Button>}>{orderApiErrorMessage(error)}</Feedback>}
      {loading && adapterError === null && <LoadingState label="Loading orders" />}
      {!loading && !error && page?.data.length === 0 && <EmptyState title="No orders found">Try a different search or remove one of the filters.</EmptyState>}
      {!loading && !error && page && page.data.length > 0 && <>
        <p className="text-caption text-text-muted" aria-live="polite">{page.total} {page.total === 1 ? "order" : "orders"}</p>
        <div role="region" className="-mx-4 mb-3 overflow-x-auto overscroll-x-contain px-4 pb-2 md:hidden" aria-label="Orders, scroll horizontally to view customer, total, statuses and details">
          <ul className="m-0 min-w-[900px] list-none divide-y divide-border border-b border-border p-0">
            {page.data.map((order) => <OrderMobileRow key={order.orderReference} order={order} />)}
          </ul>
        </div>
        <div className="hidden md:block"><DataTable caption="Orders">
          <thead className="sr-only bg-surface-sunken text-caption text-text-muted md:not-sr-only md:table-header-group"><tr><th className="px-3 py-3 font-normal">Reference / date</th><th className="px-3 py-3 font-normal">Customer</th><th className="px-3 py-3 text-right font-normal">Product total</th><th className="px-3 py-3 font-normal">Statuses</th><th className="px-3 py-3 text-right font-normal">Details</th></tr></thead>
          <tbody>{page.data.map((order) => <OrderRow key={order.orderReference} order={order} />)}</tbody>
        </DataTable></div>
        <Pagination label="Order pages" page={query.page} busy={loading} canPrevious={canPrevious} canNext={canNext} onPrevious={() => changePage(query.page - 1)} onNext={() => changePage(query.page + 1)} />
      </>}
    </>}
  </Shell>;
}

function OrderMobileRow({ order }: { order: OrderListItem }) {
  return <li className="grid min-h-[5.5rem] grid-cols-[3.5rem_13rem_14rem_8rem_27rem_6rem] items-center gap-2 py-2">
    <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center bg-surface-sunken text-title font-medium text-text-muted">{Array.from(order.customer.name.trim())[0]?.toLocaleUpperCase() ?? "?"}</span>
    <span className="min-w-0"><Link className="break-all text-body font-semibold text-text underline underline-offset-4" href={`/orders/${encodeURIComponent(order.orderReference)}`}>{order.orderReference}</Link><span className="block text-caption text-text-muted">{formatOrderDate(order.createdAt)}</span></span>
    <span className="min-w-0"><span className="block break-words text-small text-text">{order.customer.name}</span><span className="block break-all text-caption text-text-muted">{order.customer.email}</span></span>
    <span className="text-small text-text">{formatNaira(order.productTotalKobo)}</span>
    <span className="flex min-w-0 flex-wrap gap-1">{getOrderBadges(order).map((badge) => <Badge key={badge.label} tone={badgeTone(badge.value)}>{badge.label}: {statusLabel(badge.value)}</Badge>)}</span>
    <span className="flex items-center gap-1"><WhatsAppAction order={order} /><Link aria-label={`View order ${order.orderReference}`} className="inline-flex min-h-11 items-center justify-center px-2 text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href={`/orders/${encodeURIComponent(order.orderReference)}`}>View order</Link></span>
  </li>;
}

function OrderRow({ order }: { order: OrderListItem }) {
  return <tr className="block border-b border-border py-3 md:table-row md:py-0">
    <td data-label="Reference / date" className="flex min-w-0 items-center justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><span className="min-w-0"><Link className="break-all font-semibold underline underline-offset-4" href={`/orders/${encodeURIComponent(order.orderReference)}`}>{order.orderReference}</Link><span className="block text-caption text-text-muted">{formatOrderDate(order.createdAt)}</span></span></td>
    <td data-label="Customer" className="flex min-w-0 justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><span className="min-w-0 break-words text-right md:text-left">{order.customer.name}<span className="block break-all text-caption text-text-muted">{order.customer.email}</span></span></td>
    <td data-label="Product total" className="flex justify-between gap-3 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:text-right md:before:content-none"><span className="text-right">{formatNaira(order.productTotalKobo)}</span></td>
    <td data-label="Statuses" className="flex flex-wrap justify-between gap-2 py-1.5 before:eyebrow before:text-text-muted md:table-cell md:px-3 md:py-3 md:before:content-none"><div className="flex min-w-0 flex-wrap justify-end gap-1 md:justify-start">{getOrderBadges(order).map((badge) => <Badge key={badge.label} tone={badgeTone(badge.value)}>{badge.label}: {statusLabel(badge.value)}</Badge>)}</div></td>
    <td data-label="Details" className="flex justify-end py-1.5 text-right md:table-cell md:px-3 md:py-3"><WhatsAppAction order={order} /><Link className="inline-flex min-h-11 items-center px-2 text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href={`/orders/${encodeURIComponent(order.orderReference)}`}>View order</Link></td>
  </tr>;
}

function WhatsAppAction({ order }: { order: OrderListItem }) {
  const whatsapp = order.customer.whatsapp;
  if (!whatsapp || !/^\+[1-9]\d{7,14}$/.test(whatsapp)) return null;
  const firstName = order.customer.name.trim().split(/\s+/)[0] || "there";
  const message = order.productPaymentStatus === "paid"
    ? `Hi ${firstName}!\n\nThank you for shopping with Auray. We've received your payment for order ${order.orderReference} and would like to arrange delivery of your items.\n\nPlease let us know when you're available to receive your order.`
    : order.productPaymentStatus === "pending"
      ? `Hi ${firstName}!\n\nThank you for shopping with Auray. We're reaching out regarding your order ${order.orderReference}. Please let us know if you need any assistance.`
      : `Hi ${firstName}!\n\nWe're contacting you about your Auray order ${order.orderReference}. Please let us know how we can help.`;
  const href = `https://wa.me/${whatsapp.slice(1)}?text=${encodeURIComponent(message)}`;
  return <a href={href} target="_blank" rel="noreferrer" aria-label={`Contact ${order.customer.name} via WhatsApp`} title="Contact via WhatsApp" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"><MessageCircle aria-hidden="true" size={18} /></a>;
}
