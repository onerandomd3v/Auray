"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { CustomerAuthFlow } from "./customer-auth-flow";
import { clearCustomerCsrfIfMatches, customerDeliveryEstimateLabel, customerRefundStatusLabel, customerRequest, customerSessionHeaders, customerSessionIsCurrent, customerSessionRequest, customerStatusLabel, formatCustomerDate, formatNgnKobo, orderSupportLinks, CUSTOMER_SESSION_CHANGED, type CustomerOrderDetailResponse, type CustomerOrder, type CustomerSessionSnapshot } from "../../lib/customer-portal";
import { customerReceiptHtml } from "../../lib/customer-receipt";

type State = { kind: "loading" } | { kind: "signed-out"; version: number } | { kind: "loaded"; session: CustomerSessionSnapshot; order: CustomerOrder } | { kind: "unavailable"; session: CustomerSessionSnapshot } | { kind: "error" };

export function CustomerOrderDetail({ reference, supportEmail, whatsappUrl }: { reference: string; supportEmail: string | null; whatsappUrl: string | null }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const signedOutRef = useRef(state.kind === "signed-out");
  signedOutRef.current = state.kind === "signed-out";
  const load = useCallback(async (session?: CustomerSessionSnapshot, expectedBinding?: string, retry = 0, background = false) => {
    const requestId = ++generation.current;
    setBusy(false);
    if (!background || !signedOutRef.current) setState({ kind: "loading" });
    setError("");
    try {
      let activeSession = session;
      if (!activeSession) {
        const check = await customerSessionRequest(expectedBinding);
        if (requestId !== generation.current) return;
        if (!check.ok) {
          if (check.code === CUSTOMER_SESSION_CHANGED && retry < 1) { await load(undefined, undefined, retry + 1); return; }
          if (!background || !signedOutRef.current) setState(check.response.status === 401 || check.code === CUSTOMER_SESSION_CHANGED ? { kind: "signed-out", version: requestId } : { kind: "error" }); return;
        }
        activeSession = check.data;
      }
      if (!customerSessionIsCurrent(activeSession)) { await load(); return; }
      const result = await customerRequest<CustomerOrderDetailResponse>(`/api/customer/orders/${encodeURIComponent(reference)}`, { headers: customerSessionHeaders(activeSession) });
      if (requestId !== generation.current) return;
      if (!customerSessionIsCurrent(activeSession) || !result.ok && result.code === CUSTOMER_SESSION_CHANGED) { await load(); return; }
      if (result.ok) { setState({ kind: "loaded", session: activeSession, order: result.data.data }); return; }
      if (result.response.status === 401) { setState({ kind: "signed-out", version: requestId }); return; }
      if (result.response.status === 404) {
        const sessionCheck = await customerSessionRequest(activeSession.sessionBinding);
        if (requestId !== generation.current) return;
        if (!sessionCheck.ok) {
          if (sessionCheck.code === CUSTOMER_SESSION_CHANGED) { await load(); return; }
          setState(sessionCheck.response.status === 401 ? { kind: "signed-out", version: requestId } : { kind: "error" }); return;
        }
      } else {
        setState({ kind: "error" }); return;
      }
      setState({ kind: "unavailable", session: activeSession });
    } catch (reason) { if (requestId === generation.current) { if (reason instanceof Error && reason.name === "CustomerSessionChangedError") await load(); else if (!background || !signedOutRef.current) setState({ kind: "error" }); } }
  }, [reference]);

  useEffect(() => {
    void load().catch(() => setState({ kind: "error" }));
    const sync = () => { if (document.visibilityState === "visible") void load(undefined, undefined, 0, true); };
    window.addEventListener("focus", sync); document.addEventListener("visibilitychange", sync);
    const onSessionChanged = () => { void load(undefined, undefined, 0, true); };
    window.addEventListener("auray:customer-session-changed", onSessionChanged);
    return () => { generation.current += 1; window.removeEventListener("focus", sync); document.removeEventListener("visibilitychange", sync); window.removeEventListener("auray:customer-session-changed", onSessionChanged); };
  }, [load]);

  if (state.kind === "loading") return <div aria-busy="true" className="flex flex-col gap-5"><span className="sr-only">Loading order details</span><Skeleton className="h-12 w-64" /><Skeleton className="h-32" /><Skeleton className="h-56" /></div>;
  if (state.kind === "signed-out") return <div className="max-w-xl"><CustomerAuthFlow key={state.version} heading="Sign in to view this order" destination={`/orders/${reference}`} onAuthenticated={async (verification) => { await load(undefined, verification.sessionBinding); }} /></div>;
  if (state.kind === "error") return <div className="flex flex-col gap-5"><Alert tone="danger" title="Order details are temporarily unavailable" action={<Button size="sm" variant="secondary" onClick={() => { setState({ kind: "loading" }); void load().catch(() => setState({ kind: "error" })); }}>Try again</Button>}>We couldn't check your sign-in or load this order. Please try again in a moment.</Alert><Link href="/orders" className="link-draw inline-flex min-h-11 items-center self-start text-small">Back to My Orders</Link></div>;
  if (state.kind === "unavailable") return <div className="flex flex-col gap-6"><Alert tone="danger" title="This order isn't available to this account">A matching email or order reference alone does not grant access. An eligible historical guest order must be claimed from its valid private receipt using the verified checkout email. Expired unclaimed receipt proof cannot be restored here.</Alert><Link href="/orders" className="link-draw inline-flex min-h-11 items-center self-start text-small">Back to My Orders</Link></div>;

  const order = state.order;
  const supportLinks = orderSupportLinks(order.reference, supportEmail, whatsappUrl);
  const paymentTone = order.productPayment.status === "paid" ? "success" : ["failed", "cancelled"].includes(order.productPayment.status) ? "danger" : "warning";
  const download = () => {
    const blob = new Blob([customerReceiptHtml(order)], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = `auray-order-${order.reference}.html`; link.rel = "noopener";
    document.body.appendChild(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const logout = async () => {
    const session = state.session;
    if (!customerSessionIsCurrent(session)) { await load(); return; }
    setBusy(true); setError("");
    try {
      const result = await customerRequest<undefined>("/api/customer/auth/session", { method: "DELETE", headers: customerSessionHeaders(session, { "x-csrf-token": session.csrfToken }) });
      if (!customerSessionIsCurrent(session) || !result.ok && result.code === CUSTOMER_SESSION_CHANGED) { await load(); return; }
      if (result.ok || result.response.status === 401) { clearCustomerCsrfIfMatches(session.csrfToken); window.dispatchEvent(new Event("auray:customer-session-changed")); setState({ kind: "signed-out", version: generation.current + 1 }); }
      else setError("Sign out could not be completed. Please try again.");
    } catch { setError("Sign out could not be completed. Please try again."); }
    finally { setBusy(false); }
  };

  return (
    <article className="customer-receipt-area flex flex-col gap-8">
      <div className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div><Link href="/orders" className="link-draw inline-flex min-h-11 items-center text-caption">My Orders</Link><p className="index mt-3 text-text-muted">Order details</p><h1 className="mt-2 font-display text-display-sm text-text sm:text-display-md">Order {order.reference}</h1><p className="mt-2 text-small text-text-muted">Placed <time dateTime={order.createdAt}>{formatCustomerDate(order.createdAt)}</time> (Lagos time)</p></div>
        <Button variant="link" disabled={busy} onClick={() => void logout()}>Sign out</Button>
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <section aria-label="Order status" className="grid grid-cols-1 gap-5 border-y border-border py-6 sm:grid-cols-3">
        <div><p className="text-caption text-text-muted">Product payment</p><Badge tone={paymentTone} className="mt-2">{customerStatusLabel(order.productPayment.status)}</Badge></div>
        <div><p className="text-caption text-text-muted">Fulfilment</p><p className="mt-2 text-small text-text">{customerStatusLabel(order.fulfilmentStatus)}</p></div>
        <div><p className="text-caption text-text-muted">Product total</p><p className="mt-2 text-body-lg tabular-nums text-text">{formatNgnKobo(order.productTotal.amountKobo)}</p><p className="mt-1 text-caption text-text-muted">Original product payment {order.originalPayment ? formatNgnKobo(order.originalPayment.amountKobo) : "not confirmed"}</p></div>
      </section>
      <section aria-labelledby="purchased-items-title">
        <h2 id="purchased-items-title" className="font-display text-title text-text">Items purchased</h2>
        <div className="mt-4 flex flex-col divide-y divide-border border-y border-border">{order.items.map((item, index) => <div key={`${item.sku}-${index}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 py-5 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
          <div><h3 className="text-body-lg text-text">{item.name}</h3><p className="mt-1 text-caption text-text-muted">{item.color} · Size {item.size} · {item.sku}</p></div>
          <p className="text-small text-text-muted">Qty {item.quantity} <span className="hidden sm:inline">× {formatNgnKobo(item.unitPrice.amountKobo)}</span></p>
          <p className="col-start-2 row-start-1 text-right text-small tabular-nums text-text sm:col-auto sm:row-auto">{formatNgnKobo(item.lineTotal.amountKobo)}</p>
        </div>)}</div>
        <p className="mt-5 flex justify-between gap-4 text-body-lg text-text"><span>Product total</span><span className="tabular-nums">{formatNgnKobo(order.productTotal.amountKobo)}</span></p>
        <p className="mt-3 text-caption text-text-muted">This total is for products only. Delivery arrangements and any delivery fee are quoted and paid separately outside this website.</p>
      </section>
      <section aria-labelledby="delivery-estimate-title" className="border-t border-border pt-6">
        <h2 id="delivery-estimate-title" className="font-display text-title text-text">Delivery estimate</h2>
        <p className={`mt-3 text-small ${order.productPayment.status === "paid" && order.deliveryEstimate ? "text-text" : "text-text-muted"}`}>{customerDeliveryEstimateLabel(order.productPayment.status, order.deliveryEstimate)}</p>
        <p className="mt-2 text-caption text-text-muted">Delivery estimates are not guaranteed dates. Delivery is arranged and paid separately from your online product payment.</p>
      </section>
      <section aria-labelledby="refund-title" className="border-t border-border pt-6">
        <h2 id="refund-title" className="font-display text-title text-text">Product refund</h2>
        {order.refund?.status === "manual_support" ? <p className="mt-3 text-small text-text-muted">Refund requests for this payment method are handled manually through customer support. No repayment is shown as confirmed here.</p> : <>
          <p className="mt-3 text-small text-text">{order.refund ? customerRefundStatusLabel(order.refund.status) : "Refund status unavailable"}</p>
          {order.refund && BigInt(order.refund.amountConfirmedKobo) > 0n ? <p className="mt-2 text-small text-text">Provider-confirmed refund amount {formatNgnKobo(order.refund.amountConfirmedKobo)}</p> : null}
          {order.refund?.request?.status === "pending" ? <p className="mt-2 text-caption text-text-muted">A refund request is being processed{order.refund.request.amountRequestedKobo ? ` for ${formatNgnKobo(order.refund.request.amountRequestedKobo)}` : ""}. This amount is requested, not confirmed as returned.</p> : null}
          {order.refund?.request?.status === "confirming" ? <p className="mt-2 text-caption text-text-muted">We&apos;re confirming the provider outcome{order.refund.request.amountRequestedKobo ? ` for ${formatNgnKobo(order.refund.request.amountRequestedKobo)}` : ""}. No additional refund amount is confirmed yet.</p> : null}
          {order.refund?.request?.status === "not_completed" ? <p className="mt-2 text-caption text-text-muted">A refund request was not completed. Contact support if you need help.</p> : null}
          {order.refund?.estimatedArrival ? <p className="mt-2 text-caption text-text-muted">After Bachs sends a card refund, banks usually take {order.refund.estimatedArrival} to show it. This is an estimate, not a promise.</p> : null}
          <p className="mt-2 text-caption text-text-muted">For new eligible NGN card refunds, no additional refund processing fee is deducted from the customer. Historical refunds retain their original terms.</p>
        </>}
      </section>
      <section aria-labelledby="support-title" className="border-t border-border pt-6">
        <h2 id="support-title" className="font-display text-title text-text">Need help?</h2><p className="mt-2 text-small text-text-muted">Contact Auray about this order using a configured support channel.</p>
        <div className="mt-3 flex flex-wrap gap-4">{supportLinks.whatsapp ? <a href={supportLinks.whatsapp} target="_blank" rel="noreferrer" className="link-draw inline-flex min-h-11 items-center text-small">Contact support on WhatsApp</a> : null}{supportLinks.email ? <a href={supportLinks.email} className="link-draw inline-flex min-h-11 items-center text-small">Email support</a> : null}<Link href={supportLinks.supportPage} className="link-draw inline-flex min-h-11 items-center text-small">View support details</Link></div>
      </section>
      <div className="print:hidden flex flex-wrap gap-3 border-t border-border pt-6"><Button onClick={() => window.print()}>Print receipt</Button><Button variant="secondary" onClick={download}>Download receipt</Button></div>
    </article>
  );
}
