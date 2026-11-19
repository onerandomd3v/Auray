"use client";

import { useEffect } from "react";
import { adminFetch } from "../client/admin-fetch";

const refreshOwnerSession = () => adminFetch("/api/admin/auth/session").then(() => undefined);

export function AdminSessionRefresh({
  pathname,
  environment = process.env.NODE_ENV,
  refresh = refreshOwnerSession,
}: {
  pathname: string;
  environment?: string;
  refresh?: () => Promise<unknown>;
}) {
  useEffect(() => {
    if (environment === "development") return;
    void refresh().catch(() => undefined);
  }, [environment, pathname, refresh]);
  return null;
}
