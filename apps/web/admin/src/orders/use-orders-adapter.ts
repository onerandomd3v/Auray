"use client";

import { useEffect, useState } from "react";
import type { OrdersAdapter } from "./adapter";
import { getOrdersAdapter, resolveOrdersAdapter } from "./adapter";

export const isAdminMockMode = process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_ADMIN_DATA_MODE === "mock" && process.env.NEXT_PUBLIC_ADMIN_E2E !== "1";

export function useOrdersAdapter(loadAdapter: () => ReturnType<typeof getOrdersAdapter> = getOrdersAdapter) {
  const [adapter, setAdapter] = useState<OrdersAdapter | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setAdapter(null);
    setError(null);
    resolveOrdersAdapter(loadAdapter).then((result) => {
      if (!active) return;
      setAdapter(result.adapter);
      setError(result.error);
    });
    return () => { active = false; };
  }, [attempt, loadAdapter]);
  return { adapter, error, isLoading: adapter === null && error === null, retry: () => setAttempt((current) => current + 1), isMock: isAdminMockMode };
}
