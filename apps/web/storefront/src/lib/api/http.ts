import { isIP } from "node:net";
import { ApiError, isProblem, parseRetryAfter } from "./errors";
import type {
  CartLine,
  Category,
  CategoryQuery,
  CheckoutCreated,
  CheckoutPreview,
  CheckoutReplay,
  CheckoutRequest,
  GuestOrder,
  Page,
  PaymentInitiation,
  Policy,
  Product,
  ProductQuery,
  StorefrontApi,
  StoreInfo,
} from "./types";

type FetchOptions = {
  method?: "GET" | "POST";
  body?: unknown;
  headers?: Record<string, string>;
  /** Seconds to cache public reads in the Next.js data cache; omit for no-store. */
  revalidate?: number;
};

/** A request that takes longer than this is abandoned and reported as a network error. */
export const API_TIMEOUT_MS = 10_000;

/** Typed fetch against the NestJS API. Unwraps `{ data }` envelopes and throws ApiError on failure. */
export function createHttpClient(baseUrl: string, fetchImpl: typeof fetch = fetch) {
  const root = baseUrl.replace(/\/+$/, "");

  async function request<T>(path: string, options: FetchOptions = {}): Promise<{ data: T; meta?: unknown }> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Correlation-ID": crypto.randomUUID(),
      ...options.headers,
    };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";

    const cacheOptions: RequestInit & { next?: { revalidate: number } } =
      options.revalidate === undefined ? { cache: "no-store" } : { next: { revalidate: options.revalidate } };

    let response: Response;
    try {
      response = await fetchImpl(`${root}/v1${path}`, {
        method: options.method ?? "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
        ...cacheOptions,
      });
    } catch {
      // Includes timeouts. Writes are safe to retry: checkout is idempotent by key, payment start by token.
      throw new ApiError({ status: 0, code: "NETWORK_ERROR", message: "Network request failed" });
    }

    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
      if (isProblem(payload)) throw ApiError.fromProblem(payload, retryAfter);
      throw new ApiError({
        status: response.status,
        code: response.status === 404 ? "NOT_FOUND" : response.status >= 500 ? "SERVICE_UNAVAILABLE" : "UNEXPECTED_RESPONSE",
        message: response.statusText || "Request failed",
        correlationId: response.headers.get("X-Correlation-ID"),
        retryAfterSeconds: retryAfter,
      });
    }
    if (!payload || typeof payload !== "object" || !("data" in payload)) {
      throw new ApiError({ status: response.status, code: "UNEXPECTED_RESPONSE", message: "Malformed API response" });
    }
    return payload as { data: T; meta?: unknown };
  }

  return { request };
}

function productQueryString(query: ProductQuery | CategoryQuery = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/** Live client used when an API origin is configured. */
export function createLiveApi(baseUrl: string, fetchImpl?: typeof fetch): StorefrontApi {
  const { request } = createHttpClient(baseUrl, fetchImpl);
  return {
    async listCategories(query) {
      if (query) return (await request<Category[]>(`/catalog/categories${productQueryString(query)}`, { revalidate: 60 })) as Page<Category>;
      const data: Category[] = [];
      let cursor: string | undefined;
      do {
        const page = await request<Category[]>(`/catalog/categories${productQueryString({ limit: 100, cursor })}`, { revalidate: 60 });
        data.push(...page.data);
        cursor = (page.meta as { nextCursor?: string | null } | undefined)?.nextCursor ?? undefined;
      } while (cursor);
      return { data, meta: { nextCursor: null } };
    },
    async listProducts(query) {
      return (await request<Product[]>(`/catalog/products${productQueryString(query)}`, { revalidate: 60 })) as Page<Product>;
    },
    async getProduct(slug) {
      try {
        return (await request<Product>(`/catalog/products/${encodeURIComponent(slug)}`, { revalidate: 60 })).data;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    async getCurrentPolicy() {
      return (await request<Policy>("/policies/current", { revalidate: 60 })).data;
    },
    async previewCheckout(items: CartLine[]) {
      return (await request<CheckoutPreview>("/checkouts/preview", { method: "POST", body: { items } })).data;
    },
    async createCheckout(body: CheckoutRequest, idempotencyKey: string, options?: { clientIp?: string; customerSession?: string; customerBffKey?: string; customerBffKeyId?: string }) {
      const headers: Record<string, string> = { "Idempotency-Key": idempotencyKey };
      // The API rate-limits checkout by the shopper's address, read from CF-Connecting-IP.
      if (options?.clientIp && isIP(options.clientIp) !== 0) headers["CF-Connecting-IP"] = options.clientIp;
      if (options?.customerSession && options.customerBffKey && options.customerBffKeyId) {
        headers["X-Customer-Session"] = options.customerSession;
        headers["X-Customer-BFF-Key"] = options.customerBffKey;
        headers["X-Customer-BFF-Key-Id"] = options.customerBffKeyId;
      }
      return (await request<CheckoutCreated | CheckoutReplay>("/checkouts", { method: "POST", body, headers })).data;
    },
    async initiatePayment(orderReference: string, paymentInitiationToken: string) {
      // Empty body by contract; the bearer is the only credential and never appears in the URL.
      return (
        await request<PaymentInitiation>(`/guest/orders/${encodeURIComponent(orderReference)}/payment`, {
          method: "POST",
          headers: { Authorization: `Bearer ${paymentInitiationToken}` },
        })
      ).data;
    },
    async getGuestOrder(orderReference: string, guestAccessToken: string) {
      return (
        await request<GuestOrder>(`/guest/orders/${encodeURIComponent(orderReference)}`, {
          headers: { Authorization: `Bearer ${guestAccessToken}` },
        })
      ).data;
    },
    async getStoreInfo() {
      const info = (await request<{ businessName: string; supportEmail: string | null; supportPhone: string | null; whatsappUrl: string | null; businessAddress: string | null } | null>("/store-info", { revalidate: 60 })).data;
      return info ? {
        storeName: info.businessName,
        supportEmail: info.supportEmail,
        supportPhone: info.supportPhone,
        whatsapp: info.whatsappUrl,
        supportHours: null,
      } satisfies StoreInfo : null;
    },
  };
}
