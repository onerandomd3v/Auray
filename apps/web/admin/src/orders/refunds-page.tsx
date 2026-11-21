"use client";

import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "../components/button";
import { Feedback, LoadingState, PreviewStatus } from "../components/feedback";
import { AdminShell } from "../components/admin-shell";
import { PageHeader } from "../components/page-header";
import { apiRefundAdapter, type RefundAdapter } from "./refunds";
import { RefundReview } from "./refund-review";
import type { RefundPaymentReview } from "./types";

type ShellComponent = ComponentType<{ children: ReactNode }>;

export function RefundsPage({ adapter: providedAdapter, Shell = AdminShell }: { adapter?: RefundAdapter; Shell?: ShellComponent }) {
  const isMock = process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_ADMIN_DATA_MODE === "mock" && process.env.NEXT_PUBLIC_ADMIN_E2E !== "1";
  const [adapter, setAdapter] = useState<RefundAdapter | null>(providedAdapter ?? (isMock ? null : apiRefundAdapter));
  const [payments, setPayments] = useState<RefundPaymentReview[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [adapterError, setAdapterError] = useState<unknown>(null);
  const [pageError, setPageError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);

  useEffect(() => {
    if (providedAdapter) {
      setAdapter(providedAdapter);
      setAdapterError(null);
      return;
    }
    if (!isMock) {
      setAdapter(apiRefundAdapter);
      setAdapterError(null);
      return;
    }
    let active = true;
    setAdapter(null);
    import("./mock-refunds").then(({ mockRefundAdapter }) => {
      if (active) setAdapter(mockRefundAdapter);
    }).catch((reason: unknown) => {
      if (!active) return;
      setAdapterError(reason);
      setError(reason);
      setLoading(false);
    });
    return () => { active = false; };
  }, [providedAdapter, isMock]);

  const loadFirst = useCallback(async () => {
    if (!adapter) return;
    const requestId = ++sequence.current;
    setPayments([]); setNextCursor(null); setError(null); setPageError(null); setLoading(true);
    try {
      const result = await adapter.listRefundPayments();
      if (requestId !== sequence.current) return;
      setPayments([...result.data]); setNextCursor(result.nextCursor);
    } catch (reason) {
      if (requestId === sequence.current) setError(reason);
    } finally {
      if (requestId === sequence.current) setLoading(false);
    }
  }, [adapter, attempt]);

  useEffect(() => {
    void loadFirst();
    return () => { sequence.current += 1; };
  }, [loadFirst]);

  async function loadMore() {
    if (!adapter || !nextCursor || loading || loadingMore || error !== null) return;
    const requestId = sequence.current;
    const cursor = nextCursor;
    setLoadingMore(true); setPageError(null);
    try {
      const result = await adapter.listRefundPayments(cursor);
      if (requestId !== sequence.current) return;
      setPayments((current) => {
        const seen = new Set(current.map((payment) => payment.paymentAttemptId));
        return [...current, ...result.data.filter((payment) => !seen.has(payment.paymentAttemptId))];
      });
      setNextCursor(result.nextCursor);
    } catch (reason) {
      if (requestId === sequence.current) setPageError(reason);
    } finally {
      if (requestId === sequence.current) setLoadingMore(false);
    }
  }

  return <Shell>
    {isMock && !providedAdapter && <PreviewStatus />}
    <PageHeader eyebrow="Owner payments" title="Refund review" description="Review payment eligibility and refund history before requesting a refund. The owner service verifies eligibility again when you confirm." />
    {(loading || (!adapter && adapterError === null)) && <LoadingState label="Loading refund review" />}
    {!loading && error !== null && <Feedback title="Refund review could not be loaded" action={<Button variant="quiet" onClick={() => setAttempt((current) => current + 1)}>Try again</Button>}>The authenticated owner refund review is unavailable. No eligibility or amount has been inferred.</Feedback>}
    {!loading && error === null && adapter && <>
      <RefundReview payments={payments} adapter={adapter} />
      {pageError !== null && <Feedback title="More refund records could not be loaded" action={<Button variant="quiet" disabled={loadingMore} onClick={() => void loadMore()}>Retry</Button>}>The records already loaded remain available.</Feedback>}
      {nextCursor && <div className="mt-5 flex justify-center"><Button variant="secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : "Load more payments"}</Button></div>}
    </>}
  </Shell>;
}
