"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CustomerAuthFlow } from "./customer-auth-flow";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { customerDeliveryEstimateLabel, customerRequest, customerStatusLabel, formatCustomerDate, formatNgnKobo, type CustomerOrderListResponse, type CustomerOrderSummary, type CustomerSession } from "../../lib/customer-portal";

type View = { kind: "checking" } | { kind: "signed-out" } | { kind: "unavailable" } | { kind: "orders"; session: CustomerSession; items: CustomerOrderSummary[]; cursor: string | null };

export function CustomerOrderHistory() {
  const [view, setView] = useState<View>({ kind: "checking" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [logoutError, setLogoutError] = useState(false);

  const loadFirstPage = useCallback(async (session: CustomerSession) => {
    setView({ kind: "checking" }); setError("");
    try {
      const page = await customerRequest<CustomerOrderListResponse>("/api/customer/orders?limit=20", { headers: { accept: "application/json" } });
      if (!page.ok) {
        if (page.response.status === 401) { setView({ kind: "signed-out" }); return; }
        setError("We couldn't load your orders. Please try again."); setView({ kind: "orders", session, items: [], cursor: null }); return;
      }
      setView({ kind: "orders", session, items: page.data.items, cursor: page.data.nextCursor });
    } catch {
      setError("We couldn't load your orders. Please try again."); setView({ kind: "orders", session, items: [], cursor: null }); return;
    }
  }, []);

  const checkSession = useCallback(async () => {
    const result = await customerRequest<CustomerSession>("/api/customer/auth/session");
    if (!result.ok) { setView(result.response.status === 401 ? { kind: "signed-out" } : { kind: "unavailable" }); return; }
    await loadFirstPage(result.data);
  }, [loadFirstPage]);

  useEffect(() => { void checkSession().catch(() => { setView({ kind: "unavailable" }); }); }, [checkSession]);

  const nextPage = async () => {
    if (view.kind !== "orders" || !view.cursor || busy) return;
    setBusy(true); setError("");
    try {
      const page = await customerRequest<CustomerOrderListResponse>(`/api/customer/orders?limit=20&cursor=${encodeURIComponent(view.cursor)}`);
      if (!page.ok) {
        if (page.response.status === 401) { setView({ kind: "signed-out" }); return; }
        setError("We couldn't load the next page. Your current orders are still here."); return;
      }
      setView({ ...view, items: [...view.items, ...page.data.items], cursor: page.data.nextCursor });
    } catch { setError("We couldn't load the next page. Your current orders are still here."); }
    finally { setBusy(false); }
  };

  const logout = async () => {
    const csrf = readCsrf();
    if (!csrf) { setLogoutError(true); return; }
    setBusy(true); setLogoutError(false);
    try {
      const result = await customerRequest<undefined>("/api/customer/auth/session", { method: "DELETE", headers: { "x-csrf-token": csrf } });
      if (result.ok) { setView({ kind: "signed-out" }); setLogoutError(false); }
      else if (result.response.status === 401) { setView({ kind: "signed-out" }); setLogoutError(false); }
      else setLogoutError(true);
    } catch { setLogoutError(true); }
    finally { setBusy(false); }
  };

  if (view.kind === "checking") return <div aria-busy="true" className="flex flex-col gap-5"><span className="sr-only">Loading your orders</span><Skeleton className="h-12 w-64" /><Skeleton className="h-36" /><Skeleton className="h-36" /></div>;
  if (view.kind === "signed-out") return <div className="max-w-xl"><CustomerAuthFlow heading="Sign in to view your orders" destination="/orders" onAuthenticated={async () => { await checkSession(); }} /></div>;
  if (view.kind === "unavailable") return <Alert tone="danger" title="My Orders is temporarily unavailable" action={<Button size="sm" variant="secondary" onClick={() => { setView({ kind: "checking" }); void checkSession().catch(() => setView({ kind: "unavailable" })); }}>Try again</Button>}>We couldn't check your sign-in or load your orders. Please try again in a moment.</Alert>;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div><p className="index text-text-muted">My Orders</p><h1 className="mt-2 font-display text-display-sm text-text sm:text-display-md">Your orders</h1><p className="mt-2 text-small text-text-muted">Signed in as {view.session.email}</p></div>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void logout()}>Sign out</Button>
      </div>
      {logoutError ? <Alert tone="danger" title="You are still signed in">We couldn't complete sign out. Please try again.</Alert> : null}
      {error ? <Alert tone="danger" title="Orders couldn't be loaded" action={<Button size="sm" variant="secondary" onClick={() => void loadFirstPage(view.session)}>Try again</Button>}>{error}</Alert> : null}
      {view.items.length === 0 && !error ? (
        <div className="border-y border-border py-12"><h2 className="font-display text-title text-text">No orders are linked yet</h2><p className="mt-2 max-w-xl text-small text-text-muted">Signing in alone does not associate historical guest orders, even when the email matches. To link an eligible paid order, open its valid private receipt and verify the checkout email. Expired unclaimed receipt proof cannot be restored using an email address or order reference.</p><Link href="/shop" className="link-draw mt-5 inline-flex min-h-11 items-center text-small">Continue shopping</Link></div>
      ) : (
        <div className="flex flex-col divide-y divide-border">{view.items.map((order) => <OrderCard key={order.reference} order={order} />)}</div>
      )}
      {view.cursor ? <div className="flex justify-center"><Button variant="secondary" loading={busy} onClick={() => void nextPage()}>Load more orders</Button></div> : null}
      <p className="text-caption text-text-muted">Only orders specifically linked to this verified email are shown. Guest checkout remains available without signing in.</p>
    </div>
  );
}

function OrderCard({ order }: { order: CustomerOrderSummary }) {
  const badgeTone = order.productPayment.status === "paid" ? "success" : ["failed", "cancelled"].includes(order.productPayment.status) ? "danger" : "warning";
  return (
    <article className="grid gap-4 py-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-3"><h2 className="font-display text-title text-text">Order {order.reference}</h2><Badge tone={badgeTone}>{customerStatusLabel(order.productPayment.status)}</Badge></div>
        <p className="mt-2 text-small text-text-muted"><time dateTime={order.createdAt}>{formatCustomerDate(order.createdAt)}</time> (Lagos time){typeof order.itemCount === "number" ? ` · ${order.itemCount} ${order.itemCount === 1 ? "item" : "items"}` : ""}</p>
        <p className="mt-3 text-caption text-text-muted">Fulfilment · {customerStatusLabel(order.fulfilmentStatus)}</p>
        {order.productSummary.length > 0 ? <p className="mt-3 text-small text-text">{order.productSummary.map((item) => `${item.name} × ${item.quantity}`).join(" · ")}{order.itemCount !== undefined && order.itemCount > order.productSummary.length ? ` · and ${order.itemCount - order.productSummary.length} more` : ""}</p> : null}
        <p className="mt-2 text-caption text-text-muted">Delivery estimate · {customerDeliveryEstimateLabel(order.productPayment.status, order.deliveryEstimate)}</p>
      </div>
      <div className="flex items-center justify-between gap-5 sm:flex-col sm:items-end"><span className="text-body-lg tabular-nums text-text">{formatNgnKobo(order.productTotal.amountKobo)}</span><Link href={`/orders/${encodeURIComponent(order.reference)}`} prefetch={false} className="link-draw inline-flex min-h-11 items-center text-small">View order</Link></div>
    </article>
  );
}

function readCsrf(): string | null {
  const pair = document.cookie.split(";").map((item) => item.trim()).find((item) => item.startsWith("__Host-customer-csrf="));
  return pair ? decodeURIComponent(pair.slice("__Host-customer-csrf=".length)) : null;
}
