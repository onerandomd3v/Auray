"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { CustomerAuthFlow } from "./customer-auth-flow";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { clearCustomerCsrfIfMatches, customerDeliveryEstimateLabel, customerRequest, customerSessionHeaders, customerSessionIsCurrent, customerSessionRequest, customerStatusLabel, formatCustomerDate, formatNgnKobo, CUSTOMER_SESSION_CHANGED, type CustomerOrderListResponse, type CustomerOrderSummary, type CustomerSessionSnapshot } from "../../lib/customer-portal";

type View = { kind: "checking" } | { kind: "signed-out" } | { kind: "unavailable" } | { kind: "orders"; session: CustomerSessionSnapshot; items: CustomerOrderSummary[]; cursor: string | null };

export function CustomerOrderHistory() {
  const [view, setView] = useState<View>({ kind: "checking" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [logoutError, setLogoutError] = useState(false);
  const generation = useRef(0);
  const signedOut = view.kind === "signed-out";
  const signedOutRef = useRef(signedOut);
  signedOutRef.current = signedOut;

  const checkSession = useCallback(async function checkSession(expectedBinding?: string, retryCount = 0, background = false): Promise<void> {
    const requestId = ++generation.current;
    setBusy(false);
    if (!background || !signedOutRef.current) setView({ kind: "checking" });
    setError(""); setLogoutError(false);
    let authenticatedSession: CustomerSessionSnapshot | undefined;
    try {
      const sessionResult = await customerSessionRequest(expectedBinding);
      if (requestId !== generation.current) return;
      if (!sessionResult.ok) {
        if (sessionResult.code === CUSTOMER_SESSION_CHANGED && retryCount < 1) { await checkSession(undefined, retryCount + 1); return; }
        if (!background || !signedOutRef.current) setView(sessionResult.response.status === 401 || sessionResult.code === CUSTOMER_SESSION_CHANGED ? { kind: "signed-out" } : { kind: "unavailable" });
        return;
      }
      const session = sessionResult.data;
      authenticatedSession = session;
      const page = await customerRequest<CustomerOrderListResponse>("/api/customer/orders?limit=20", { headers: customerSessionHeaders(session) });
      if (requestId !== generation.current) return;
      if (!customerSessionIsCurrent(session)) { await checkSession(); return; }
      if (!page.ok && page.code === CUSTOMER_SESSION_CHANGED) { await checkSession(); return; }
      if (!page.ok) {
        if (page.response.status === 401) { setView({ kind: "signed-out" }); return; }
        setError("We couldn't load your orders. Please try again."); setView({ kind: "orders", session, items: [], cursor: null }); return;
      }
      if (!Array.isArray(page.data.items) || !(page.data.nextCursor === null || typeof page.data.nextCursor === "string")) throw new Error("Order history response is incomplete.");
      setView({ kind: "orders", session, items: page.data.items, cursor: page.data.nextCursor });
    } catch {
      if (requestId !== generation.current) return;
      if (authenticatedSession && customerSessionIsCurrent(authenticatedSession)) {
        setError("We couldn't load your orders. Please try again.");
        setView({ kind: "orders", session: authenticatedSession, items: [], cursor: null });
      } else if (!background || !signedOutRef.current) setView({ kind: "unavailable" });
    }
  }, []);

  const loadFirstPage = async (session: CustomerSessionSnapshot) => checkSession(session.sessionBinding);

  useEffect(() => {
    void checkSession();
    const sync = () => { if (document.visibilityState === "visible") void checkSession(undefined, 0, true); };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    const onSessionChanged = () => { void checkSession(undefined, 0, true); };
    window.addEventListener("auray:customer-session-changed", onSessionChanged);
    return () => {
      generation.current += 1;
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("auray:customer-session-changed", onSessionChanged);
    };
  }, [checkSession]);

  const nextPage = async () => {
    if (view.kind !== "orders" || !view.cursor || busy) return;
    const session = view.session;
    const requestId = ++generation.current;
    setBusy(true); setError("");
    try {
      if (!customerSessionIsCurrent(session)) { await checkSession(); return; }
      const page = await customerRequest<CustomerOrderListResponse>(`/api/customer/orders?limit=20&cursor=${encodeURIComponent(view.cursor)}`, { headers: customerSessionHeaders(session) });
      if (requestId !== generation.current) return;
      if (!customerSessionIsCurrent(session) || !page.ok && page.code === CUSTOMER_SESSION_CHANGED) { await checkSession(); return; }
      if (!page.ok) {
        if (page.response.status === 401) { setView({ kind: "signed-out" }); return; }
        setError("We couldn't load the next page. Your current orders are still here."); return;
      }
      if (!Array.isArray(page.data.items) || !(page.data.nextCursor === null || typeof page.data.nextCursor === "string")) { setError("We couldn't load the next page. Your current orders are still here."); return; }
      setView({ ...view, items: [...view.items, ...page.data.items], cursor: page.data.nextCursor });
    } catch { if (requestId === generation.current) setError("We couldn't load the next page. Your current orders are still here."); }
    finally { if (requestId === generation.current) setBusy(false); }
  };

  const logout = async () => {
    if (view.kind !== "orders") return;
    const session = view.session;
    if (!customerSessionIsCurrent(session)) { await checkSession(); return; }
    const requestId = ++generation.current;
    setBusy(true); setLogoutError(false);
    try {
      const result = await customerRequest<undefined>("/api/customer/auth/session", { method: "DELETE", headers: customerSessionHeaders(session, { "x-csrf-token": session.csrfToken }) });
      if (result.ok || result.response.status === 401) {
        if (!customerSessionIsCurrent(session)) { if (requestId === generation.current) await checkSession(); return; }
        // A same-session background refresh may have superseded this request. A confirmed
        // logout still wins for that identity, while a replacement session remains untouched.
        generation.current += 1;
        clearCustomerCsrfIfMatches(session.csrfToken);
        setBusy(false); setView({ kind: "signed-out" }); setLogoutError(false);
        window.dispatchEvent(new Event("auray:customer-session-changed"));
      } else if (requestId === generation.current) {
        if (!customerSessionIsCurrent(session) || result.code === CUSTOMER_SESSION_CHANGED) { await checkSession(); return; }
        setLogoutError(true);
      }
    } catch { if (requestId === generation.current) setLogoutError(true); }
    finally { if (requestId === generation.current) setBusy(false); }
  };

  if (view.kind === "checking") return <div aria-busy="true" className="flex flex-col gap-5"><span className="sr-only">Loading your orders</span><Skeleton className="h-12 w-64" /><Skeleton className="h-36" /><Skeleton className="h-36" /></div>;
  if (view.kind === "signed-out") return <div className="max-w-xl"><CustomerAuthFlow heading="Sign in to view your orders" destination="/orders" onAuthenticated={async (verification) => { await checkSession(verification.sessionBinding); }} /></div>;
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
        {order.productSummary && order.productSummary.length > 0 ? <p className="mt-3 text-small text-text">{order.productSummary.map((item) => `${item.name} × ${item.quantity}`).join(" · ")}{order.itemCount !== undefined && order.itemCount > order.productSummary.length ? ` · and ${order.itemCount - order.productSummary.length} more` : ""}</p> : null}
        <p className="mt-2 text-caption text-text-muted">Delivery estimate · {customerDeliveryEstimateLabel(order.productPayment.status, order.deliveryEstimate)}</p>
      </div>
      <div className="flex items-center justify-between gap-5 sm:flex-col sm:items-end"><span className="text-body-lg tabular-nums text-text">{formatNgnKobo(order.productTotal.amountKobo)}</span><Link href={`/orders/${encodeURIComponent(order.reference)}`} prefetch={false} className="link-draw inline-flex min-h-11 items-center text-small">View order</Link></div>
    </article>
  );
}
