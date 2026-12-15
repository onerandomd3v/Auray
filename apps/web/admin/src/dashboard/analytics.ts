import { useEffect, useState } from "react";
import { adminFetch, apiData } from "../client/admin-fetch";

export type Metric = {
  value: string | number | null;
  previous: string | number | null;
  changePercent: number | null;
  changeReason: string | null;
};
type Interval = { from: string; to: string };
type Variant = { productId: string; variantId: string; productName: string; sku: string };
export type Overview = {
  asOf: string;
  period: Interval & { complete: boolean; key: string };
  comparison: Interval;
  metrics: Record<
    "grossSalesKobo" | "confirmedRefundsKobo" | "netProductRevenueKobo" | "paidOrders" | "grossAverageOrderValueKobo",
    Metric
  >;
  customers:
    | { state: "unavailable"; reason: "CUSTOMER_READS_DISABLED" }
    | {
        state: "available";
        purchasingCustomers: Metric;
        firstTimeCustomers: Metric;
        returningCustomers: Metric;
        unlinkedPaidOrders: Metric;
      };
  operations: {
    asOf: string;
    unfulfilled: number;
    processing: number;
    dispatched: number;
    delivered: number;
    returned: number;
    cancelled: number;
    pendingPayments: number;
    failedPayments: number;
    pendingRefunds: number;
    paymentReviewOrders: number;
  };
};
export type Trends = {
  grain: "day" | "week" | "month";
  buckets: (Interval & { netRevenueKobo: string; paidOrders: number })[];
};
export type Inventory = {
  lowStockThreshold: number;
  outOfStockCount: number;
  lowStockCount: number;
  alerts: (Variant & { size: string; color: string; available: number; state: "out_of_stock" | "low_stock" })[];
};
export type Products = { data: (Variant & { variantName: string; grossSalesKobo: string; purchasedUnits: number })[] };
export type Recent = {
  data: {
    orderReference: string;
    createdAt: string;
    customerName: string;
    productTotalKobo: string;
    paymentStatus: string;
    fulfilmentStatus: string;
  }[];
};

type Responses = {
  overview: Overview;
  trends: Trends;
  products: Products;
  inventory: Inventory;
  "recent-orders": Recent;
};

export function useAnalytics<K extends keyof Responses>(section: K, query: string) {
  const [attempt, setAttempt] = useState(0);
  const url = "/api/admin/analytics/" + section + "?" + query;
  const [result, setResult] = useState<{ url: string; attempt: number; data?: Responses[K] }>();
  useEffect(() => {
    const controller = new AbortController();
    adminFetch(url, { signal: controller.signal })
      .then((payload) => {
        if (!controller.signal.aborted) setResult({ url, attempt, data: apiData<Responses[K]>(payload) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ url, attempt });
      });
    return () => controller.abort();
  }, [url, attempt]);
  const current = result?.url === url && result.attempt === attempt ? result : undefined;
  return { data: current?.data, failed: !!current && !current.data, retry: () => setAttempt((n) => n + 1) };
}

export function naira(kobo: string) {
  const digits = kobo.replace(/^-/, "").padStart(3, "0");
  return (
    (kobo.startsWith("-") ? "-" : "") +
    "₦" +
    BigInt(digits.slice(0, -2)).toLocaleString("en-NG") +
    "." +
    digits.slice(-2)
  );
}

const zone = "Africa/Lagos";
const timestamp = new Intl.DateTimeFormat("en-GB", { timeZone: zone, dateStyle: "medium", timeStyle: "short" });
const dateOnly = new Intl.DateTimeFormat("en-GB", { timeZone: zone, dateStyle: "medium" });
export function lagos(value: string) {
  return timestamp.format(new Date(value));
}
export function lagosDate(value: string) {
  return dateOnly.format(new Date(value));
}
export function today() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date());
}
export function customDays(from: string, to: string) {
  const valid = (s: string) =>
    /^(?!00)\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
  if (!valid(from) || !valid(to) || from > to || to > today()) return null;
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  return days <= 366 ? days : null;
}
