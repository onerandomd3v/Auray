"use client";

import { useEffect, useRef, useState } from "react";
import { getGuestOrderAction } from "../../app/(site)/receipt/[reference]/actions";
import type { StoreInfo } from "../../lib/api/types";
import { GUEST_LINK_DAYS, tokenFromFragment, type GuestOrderLoad } from "../../lib/receipt/access";
import { receiptFilename, receiptHtml } from "../../lib/receipt/document";
import { Alert } from "../ui/alert";
import { Button, ButtonLink } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Skeleton } from "../ui/skeleton";
import { OrderReceipt } from "./order-receipt";

type State = { kind: "loading" } | { kind: "no_link" } | { kind: "loaded"; load: GuestOrderLoad };

/**
 * Private order and receipt view. The read-only token is taken from the URL fragment once, the fragment is
 * removed from the address bar straight away (so it cannot be bookmarked from there, shared by accident or
 * leak into history), and the token is then kept only in memory for refreshes.
 */
export function ReceiptView({ reference, store }: { reference: string; store: Pick<StoreInfo, "storeName" | "supportEmail"> | null }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  // undefined = fragment not read yet. Read it exactly once (effects can run twice in development).
  const token = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (token.current === undefined) {
      token.current = tokenFromFragment(window.location.hash);
      if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    }
    const found = token.current;
    let cancelled = false;
    if (!found) {
      const t = window.setTimeout(() => !cancelled && setState({ kind: "no_link" }), 0);
      return () => {
        cancelled = true;
        window.clearTimeout(t);
      };
    }
    getGuestOrderAction(reference, found)
      .catch(() => ({ status: "unavailable" }) as const)
      .then((load) => !cancelled && setState({ kind: "loaded", load }));
    return () => {
      cancelled = true;
    };
  }, [reference]);

  const refresh = async () => {
    if (!token.current) return;
    setRefreshing(true);
    const load = await getGuestOrderAction(reference, token.current).catch(() => ({ status: "unavailable" }) as const);
    setState({ kind: "loaded", load });
    setRefreshing(false);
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
    <ButtonLink href="/support" variant="secondary">
      Contact us
    </ButtonLink>
  );

  if (state.kind === "no_link") {
    return (
      <EmptyState
        headingLevel="h1"
        title="Open your private order link"
        description={
          <>
            For your privacy, this page only opens from the private link we gave you after checkout. Once the page opens, the link&apos;s
            key is removed from the address bar, so open your saved link again to view order {reference}.
          </>
        }
        action={support}
      />
    );
  }

  const { load } = state;
  if (load.status === "link_invalid") {
    return (
      <EmptyState
        headingLevel="h1"
        title="This private link isn't working"
        description={
          <>
            Private order links work for {GUEST_LINK_DAYS} days from when they&apos;re issued, and an older link stops working when a new one
            is sent. Your order isn&apos;t affected. Contact us with your order reference and we&apos;ll send you a new link once we&apos;ve
            confirmed it&apos;s you.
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
        stops working, contact us for a new one.
      </p>
    </div>
  );
}
