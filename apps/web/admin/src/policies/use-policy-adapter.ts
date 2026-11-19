"use client";

import { useEffect, useState } from "react";
import type { PolicyAdapter } from "./types";
import { getPolicyAdapter, resolvePolicyAdapter } from "./adapter";

export function usePolicyAdapter(loadAdapter: () => ReturnType<typeof getPolicyAdapter> = getPolicyAdapter) {
  const [adapter, setAdapter] = useState<PolicyAdapter | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setAdapter(null);
    setError(null);
    resolvePolicyAdapter(loadAdapter).then((result) => {
      if (!active) return;
      setAdapter(result.adapter);
      setError(result.error);
    });
    return () => { active = false; };
  }, [attempt, loadAdapter]);
  return {
    adapter,
    error,
    isLoading: adapter === null && error === null,
    retry: () => setAttempt((current) => current + 1),
    isMock: process.env.NODE_ENV === "development",
  };
}
