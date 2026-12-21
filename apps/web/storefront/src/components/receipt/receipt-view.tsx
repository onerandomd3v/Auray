"use client";

import { useEffect, useRef, useState } from "react";
import type { StoreInfo } from "../../lib/api/types";
import { GUEST_LINK_DAYS, tokenFromFragment, type GuestOrderLoad } from "../../lib/receipt/access";
import { receiptFilename, receiptHtml } from "../../lib/receipt/document";
import { refreshReceipt, requestGuestOrder } from "../../lib/receipt/request";
import { Alert } from "../ui/alert";
import { Button, ButtonLink } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Skeleton } from "../ui/skeleton";
import { OrderReceipt } from "./order-receipt";
import { CustomerAuthFlow } from "../customer/customer-auth-flow";
import { customerRequest, customerSessionHeaders, customerSessionIsCurrent, customerSessionRequest, friendlyCustomerError, type CustomerSessionSnapshot, type CustomerVerificationResponse } from "../../lib/customer-portal";

type State = { kind: "loading" } | { kind: "loaded"; load: GuestOrderLoad };

/**
 * Private order and receipt view. A supplied link fragment is read once and removed straight away; the
 * checkout flow authorizes the receipt proxy with a scoped HttpOnly cookie instead of returning the token.
 */
export function ReceiptView({ reference, store, customerPortalEnabled = false }: { reference: string; store: Pick<StoreInfo, "storeName" | "supportEmail" | "whatsapp"> | null; customerPortalEnabled?: boolean }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [claimFlow, setClaimFlow] = useState(false);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimMessage, setClaimMessage] = useState("");
  const [claimError, setClaimError] = useState("");
  // undefined = fragment not read yet. Read it exactly once (effects can run twice in development).
  const token = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (token.current === undefined) {
      token.current = tokenFromFragment(window.location.hash);
      if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    }
    const found = token.current;
    let cancelled = false;
    requestGuestOrder(reference, found)
      .catch(() => ({ status: "unavailable" }) as const)
      .then((load) => !cancelled && setState({ kind: "loaded", load }));
    return () => {
      cancelled = true;
    };
  }, [reference]);

  const refresh = async () => {
    await refreshReceipt(reference, token.current, (load) => setState({ kind: "loaded", load }), setRefreshing);
  };

  const claim = async (session: CustomerSessionSnapshot): Promise<boolean> => {
    if (!customerSessionIsCurrent(session)) throw new Error("Your sign-in changed. Please verify your email again before linking this order.");
    setClaimBusy(true); setClaimError(""); setClaimMessage("");
    const headers: Record<string, string> = customerSessionHeaders(session, { "x-csrf-token": session.csrfToken });
    if (token.current) headers.authorization = `Bearer ${token.current}`;
    try {
      const result = await customerRequest<unknown>(`/api/receipt/${encodeURIComponent(reference)}/claim`, { method: "POST", headers });
      if (!customerSessionIsCurrent(session)) throw new Error("Your sign-in changed. Please verify your email again before linking this order.");
      if (!result.ok) {
        if (result.code === "CUSTOMER_SESSION_CHANGED") throw new Error("Your sign-in changed. Please verify your email again before linking this order.");
        setClaimError([404, 409, 422].includes(result.response.status) ? "This order could not be linked with the available proof and verified email. Its receipt proof may have expired, or the order may already be linked to another verified email. If you have already linked it, sign in to My Orders. A reference or email alone cannot restore expired receipt proof." : friendlyCustomerError(result.code, result.response));
        return false;
      }
      setClaimFlow(false); setClaimMessage("This order is now available in My Orders on devices where you sign in with this verified email.");
      window.dispatchEvent(new Event("auray:customer-session-changed"));
      return true;
    } catch (reason) { setClaimError(reason instanceof Error ? reason.message : "We couldn't link this order just now."); }
    finally { setClaimBusy(false); }
    return false;
  };

  const beginClaim = async () => {
    const session = await customerSessionRequest().catch(() => null);
    if (!session) { setClaimError("We couldn't check your sign-in just now. Please try again."); return; }
    if (!session.ok && session.response.status !== 401) { setClaimError("We couldn't check your sign-in just now. Please try again."); return; }
    if (!session.ok) { setClaimFlow(true); setClaimError(""); setClaimMessage("Sign in with the verified email used at checkout to continue. The order is linked only when its receipt proof and email both match."); return; }
    try {
      if (!customerSessionIsCurrent(session.data)) throw new Error("Your sign-in changed. Please try again.");
      await claim(session.data);
    } catch (reason) { setClaimError(reason instanceof Error ? reason.message : "We couldn't link this order just now."); }
  };

  const claimAfterVerification = async (verification: CustomerVerificationResponse, email: string) => {
    let session;
    try { session = await customerSessionRequest(verification.sessionBinding); }
    catch { throw new Error("We couldn't confirm your sign-in. Continue to retry without entering another code."); }
    if (!session.ok) {
      if (session.code === "CUSTOMER_SESSION_CHANGED" || session.response.status === 401) {
        const message = "Your sign-in changed. Verify your email again before linking this order.";
        setClaimError(message);
        setClaimFlow(false);
        throw new Error(message);
      }
      throw new Error("We couldn't confirm your sign-in. Continue to retry without entering another code.");
    }
    if (session.data.email.trim().toLowerCase() !== email.trim().toLowerCase()) {
      const message = "The verified account changed. Verify the checkout email again before linking this order.";
      setClaimError(message);
      setClaimFlow(false);
      throw new Error(message);
    }
    const claimed = await claim(session.data);
    if (!claimed) throw new Error("We couldn't link this order just now. Continue to retry without entering another code.");
  };

  if (state.kind === "loading") {
    return (
      <div aria-busy="true" className="flex flex-col gap-6">
        <span className="sr-only">Loading your order</span>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-12 w-72" />
        <Skeleton className="h-20" />
        <Skeleton className="h-48" />
      </div>
    );
  }

  const support = (
    <ButtonLink href={`/support?order=${encodeURIComponent(reference)}`} variant="secondary">
      Contact us
    </ButtonLink>
  );

  const { load } = state;
  if (load.status === "link_invalid") {
    return (
      <EmptyState
        headingLevel="h1"
        title="This private link isn't working"
        description={
          <>
            Private order links work for {GUEST_LINK_DAYS} days from when they&apos;re issued. If you already claimed this order, sign in to My Orders.
            Unclaimed orders cannot be recovered using an order reference or email address alone. Contact support if you have questions.
          </>
        }
        action={support}
      />
    );
  }
  if (load.status === "rate_limited" || load.status === "unavailable") {
    return (
      <Alert
        tone="danger"
        title="We couldn't load your order just now"
        action={
          <Button size="sm" variant="secondary" loading={refreshing} onClick={refresh}>
            Try again
          </Button>
        }
      >
        {load.status === "rate_limited" && load.retryAfterSeconds
          ? `Too many requests. Please try again in about ${load.retryAfterSeconds} seconds.`
          : "Please try again in a moment."}
      </Alert>
    );
  }

  const { order } = load;
  const confirming = order.productPayment.status === "created" || order.productPayment.status === "pending";
  const download = () => {
    const url = URL.createObjectURL(new Blob([receiptHtml(order, store)], { type: "text/html;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = receiptFilename(order);
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex flex-col gap-10">
      {confirming ? (
        <Alert
          tone="info"
          title="We're confirming your payment"
          action={
            <Button size="sm" variant="secondary" loading={refreshing} onClick={refresh} className="print:hidden">
              Check for updates
            </Button>
          }
        >
          This page shows only what our payment provider has confirmed. It can take a few minutes.
        </Alert>
      ) : null}
      <OrderReceipt order={order} />
      {order.productPayment.status === "succeeded" && customerPortalEnabled ? (
        <section className="border-y border-border py-7 print:hidden" aria-labelledby="claim-order-title">
          <h2 id="claim-order-title" className="font-display text-title text-text">Keep this order in My Orders</h2>
          <p className="mt-2 max-w-2xl text-small text-text-muted">You can optionally verify the email used at checkout and link this paid order to your verified email. Your private receipt remains available either way.</p>
          {claimMessage ? <Alert tone="success" className="mt-4">{claimMessage}</Alert> : null}
          {claimError ? <Alert tone="danger" className="mt-4">{claimError}</Alert> : null}
          {claimFlow ? <div className="mt-5 max-w-xl"><CustomerAuthFlow compact heading="Verify your email to continue" onAuthenticated={claimAfterVerification} /></div> : <Button className="mt-5" variant="secondary" loading={claimBusy} onClick={() => void beginClaim()}>Verify email and link order</Button>}
          <p className="mt-3 text-caption text-text-muted">Claiming is optional. It requires the verified checkout email and valid private receipt proof. Already-linked or expired unclaimed orders cannot be reassigned here.</p>
        </section>
      ) : null}
      <div className="flex flex-col gap-3 border-t border-border pt-8 sm:flex-row sm:items-center print:hidden">
        <Button onClick={() => window.print()}>Print</Button>
        <Button variant="secondary" onClick={download}>
          Download
        </Button>
        <Button variant="link" loading={refreshing} onClick={refresh} className="sm:ml-auto">
          Refresh status
        </Button>
      </div>
      <p className="text-caption text-text-muted print:hidden">
        Keep your private link safe: anyone with it can see this order. It works for {GUEST_LINK_DAYS} days from when it was issued. If it
        stops working, sign in to My Orders if you previously claimed this order. Expired unclaimed order proof cannot be restored from the reference or email alone.
      </p>
    </div>
  );
}
