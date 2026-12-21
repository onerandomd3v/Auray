import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { CustomerOrderItem, CustomerOrderListResponse, CustomerOrderSummary, CustomerOrderSummaryBase, CustomerPaymentStatus } from "../lib/customer-portal";
import type { FulfilmentStatus, OrderStatus } from "../components/ui/status";

const SESSION_COOKIE = "__Host-customer-session";
const FLOW_COOKIE = "__Secure-customer-auth-flow";
const CSRF_COOKIE = "__Host-customer-csrf";
const MAX_BODY_BYTES = 16_384;
const REQUEST_TIMEOUT_MS = 10_000;
const FLOW_COOKIE_PATH = "/api/customer/auth";
const CHALLENGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validatedCustomerApiOrigin(env: NodeJS.ProcessEnv): string | undefined {
  const value = env.CUSTOMER_API_ORIGIN ?? env.AURAY_API_URL;
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.origin !== value || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/"
      || env.NODE_ENV === "production" && parsed.protocol !== "https:") return undefined;
    return parsed.origin;
  } catch { return undefined; }
}

export function verifiedCustomerApiOrigin(env: NodeJS.ProcessEnv): string | undefined {
  const origin = validatedCustomerApiOrigin(env);
  if (!origin || new URL(origin).protocol !== "https:" || env.CUSTOMER_AUTH_API_TRANSPORT_VERIFIED !== "true") return undefined;
  return origin;
}

export function customerCheckoutApiOrigin(env: NodeJS.ProcessEnv): string | undefined {
  if (env.CUSTOMER_AUTH_ENABLED !== "true" || env.CUSTOMER_ORDER_ACCESS_ENABLED !== "true") return undefined;
  return verifiedCustomerApiOrigin(env);
}

export type CustomerAuthBffDependencies = Readonly<{ env?: NodeJS.ProcessEnv; fetcher?: typeof fetch }>;

function decodeKey(value: string | undefined): Buffer | undefined {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === 32 && bytes.toString("base64url") === value ? bytes : undefined;
}

function sessionBinding(csrfToken: string, env: NodeJS.ProcessEnv): string {
  return createHmac("sha256", decodeKey(env.CUSTOMER_AUTH_BFF_KEY)!)
    .update(`auray-customer-session-binding-v1\0${csrfToken}`).digest("base64url");
}

function hasSessionBinding(request: Request, csrfToken: string, env: NodeJS.ProcessEnv): boolean {
  return request.headers.get("x-customer-session-binding") === sessionBinding(csrfToken, env);
}

function cookie(request: Request, name: string): string | undefined {
  const value = request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}

function canonicalClientAddress(address: string): string {
  if (isIP(address) === 4) return address;
  const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (!mapped) return normalized;
  const high = Number.parseInt(mapped[1]!, 16);
  const low = Number.parseInt(mapped[2]!, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function privateHeaders(request: Request, env: NodeJS.ProcessEnv, method: string): Headers | Response {
  const publicOrigin = env.CUSTOMER_PUBLIC_ORIGIN ?? env.NEXT_PUBLIC_SITE_URL;
  const production = env.NODE_ENV === "production";
  try {
    const parsedPublic = new URL(publicOrigin ?? "");
    if (parsedPublic.origin !== publicOrigin || parsedPublic.username || parsedPublic.password || parsedPublic.search || parsedPublic.hash || parsedPublic.pathname !== "/" || production && parsedPublic.protocol !== "https:") throw new Error();
  } catch { return error(503, "CUSTOMER_AUTH_UNAVAILABLE"); }
  if (!validatedCustomerApiOrigin(env)) return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
  if (env.CUSTOMER_AUTH_ENABLED !== "true" || !publicOrigin || !decodeKey(env.CUSTOMER_AUTH_BFF_KEY) || !decodeKey(env.CUSTOMER_CLIENT_IP_HMAC_KEY)) return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
  if (production && env.CUSTOMER_AUTH_API_TRANSPORT_VERIFIED !== "true") return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
  if (method !== "GET" && request.headers.get("origin") !== publicOrigin) return error(403, "CSRF_INVALID");
  const keyId = env.CUSTOMER_AUTH_BFF_KEY_ID;
  if (!keyId || !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(keyId)) return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
  const addressHeader = production ? request.headers.get("cf-connecting-ip") : (request.headers.get("cf-connecting-ip") ?? "127.0.0.1");
  if (!addressHeader || isIP(addressHeader) === 0) return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
  const normalizedAddress = canonicalClientAddress(addressHeader);
  const headers = new Headers({
    accept: "application/json",
    "x-customer-bff-key-id": keyId,
    "x-customer-bff-key": env.CUSTOMER_AUTH_BFF_KEY!,
    "x-auray-client-ip": normalizedAddress,
    "x-auray-client-ip-signature": createHmac("sha256", decodeKey(env.CUSTOMER_CLIENT_IP_HMAC_KEY)!).update(`auray-customer-client-ip-v1\0${normalizedAddress}`).digest("base64url"),
    origin: publicOrigin,
  });
  return headers;
}

function error(status: number, code: string): Response {
  return Response.json({ error: { code, message: status === 429 ? "Too many requests. Wait a moment and try again." : "The sign-in request could not be completed." } }, { status, headers: privateHeadersResponseHeaders });
}

const privateHeadersResponseHeaders = { "Cache-Control": "private, no-store, max-age=0", "Pragma": "no-cache", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow, noarchive" };

function response(status: number, payload: unknown, cookies: string[] = [], extraHeaders: Record<string, string> = {}): Response {
  const headers = new Headers(privateHeadersResponseHeaders);
  for (const value of cookies) headers.append("Set-Cookie", value);
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  return Response.json(payload, { status, headers });
}

function cookieHeader(name: string, value: string, maxAge: number, httpOnly: boolean, path = "/", sameSite: "Strict" | "Lax" = "Strict"): string {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; Secure; SameSite=${sameSite}${httpOnly ? "; HttpOnly" : ""}`;
}

async function readObject(request: Request): Promise<Record<string, unknown> | Response> {
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return error(415, "CONTENT_TYPE_UNSUPPORTED");
  const length = Number(request.headers.get("content-length") ?? "0");
  if (!Number.isSafeInteger(length) || length > MAX_BODY_BYTES) return error(413, "PAYLOAD_TOO_LARGE");
  if (!request.body) return error(400, "MALFORMED_JSON");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return error(413, "PAYLOAD_TOO_LARGE");
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : error(400, "MALFORMED_JSON");
  } catch { return error(400, "MALFORMED_JSON"); }
}

export async function handleCustomerAuth(request: Request, action: "challenge" | "verify" | "session" | "logout", dependencies: CustomerAuthBffDependencies = {}): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const method = action === "session" ? "GET" : action === "logout" ? "DELETE" : "POST";
  const headers = privateHeaders(request, env, method);
  if (headers instanceof Response) return headers;
  const apiOrigin = env.CUSTOMER_API_ORIGIN ?? env.AURAY_API_URL!;
  const path = action === "challenge" ? "/v1/customer/auth/challenges" : action === "verify" ? "/v1/customer/auth/verify" : "/v1/customer/session";
  const sessionToken = cookie(request, SESSION_COOKIE);
  if (action === "session" || action === "logout") {
    if (!sessionToken) return response(401, { error: { code: "CUSTOMER_AUTH_REQUIRED", message: "Sign in again to continue." } });
    const csrf = cookie(request, CSRF_COOKIE);
    if (!csrf) return response(401, { error: { code: "CUSTOMER_AUTH_REQUIRED", message: "Sign in again to continue." } });
    if (request.headers.has("x-customer-session-binding") && !hasSessionBinding(request, csrf, env)) return error(409, "CUSTOMER_SESSION_CHANGED");
    if (action === "logout" && !hasSessionBinding(request, csrf, env)) return error(409, "CUSTOMER_SESSION_CHANGED");
    headers.set("authorization", `Bearer ${sessionToken}`);
  }
  if (action === "logout") {
    const csrf = cookie(request, CSRF_COOKIE);
    if (!csrf || request.headers.get("x-csrf-token") !== csrf) return error(403, "CSRF_INVALID");
    headers.set("x-csrf-token", csrf);
  }
  const flow = cookie(request, FLOW_COOKIE);
  let flowToken: string | undefined;
  if (action === "challenge" || action === "verify") {
    flowToken = flow ?? randomFlowToken();
    headers.set("x-customer-auth-flow", flowToken);
    if (action === "verify" && !flow) return error(401, "CUSTOMER_AUTH_INVALID");
  }
  let body: Record<string, unknown> | undefined;
  if (action === "challenge" || action === "verify") {
    const parsed = await readObject(request);
    if (parsed instanceof Response) return parsed;
    body = parsed;
    const expected = action === "challenge" ? new Set(["email"]) : new Set(["challengeId", "code"]);
    if (Object.keys(body).some((key) => !expected.has(key)) || action === "challenge" && (typeof body.email !== "string" || body.email.length > 320) || action === "verify" && (typeof body.challengeId !== "string" || typeof body.code !== "string" || !CHALLENGE_ID_PATTERN.test(body.challengeId) || !/^\d{6}$/.test(body.code))) return error(422, "VALIDATION_FAILED");
  }
  let upstream: Response;
  try {
    upstream = await (dependencies.fetcher ?? fetch)(new URL(path, `${apiOrigin}/`), { method, headers: new Headers({ ...Object.fromEntries(headers), ...(body ? { "content-type": "application/json" } : {}) }), body: body ? JSON.stringify(body) : undefined, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch { return error(503, "CUSTOMER_AUTH_UNAVAILABLE"); }
  let payload: unknown;
  try { payload = upstream.status === 204 ? undefined : await upstream.json(); } catch { return error(503, "CUSTOMER_AUTH_UNAVAILABLE"); }
  if (!upstream.ok) {
    const record = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
    const code = typeof record.code === "string" ? record.code : "";
    const status = upstream.status === 429 ? 429 : upstream.status === 401 ? 401 : upstream.status === 422 ? 422 : upstream.status === 403 ? 403 : 503;
    const safeCode = code === "RATE_LIMITED" ? code : status === 401 ? (action === "session" || action === "logout" ? "CUSTOMER_AUTH_REQUIRED" : "CUSTOMER_AUTH_INVALID") : status === 422 ? "VALIDATION_FAILED" : status === 403 ? "CSRF_INVALID" : "CUSTOMER_AUTH_UNAVAILABLE";
    // Keep the bearer available for a retry when revocation failed or the API is unavailable.
    // Do not clear cookies on an asynchronous response because a newer tab may have replaced them.
    const retryAfter = upstream.headers.get("retry-after");
    const retryHeaders: Record<string, string> = {};
    if (status === 429 && retryAfter && /^[1-9][0-9]{0,4}$/.test(retryAfter) && Number(retryAfter) <= 86_460) retryHeaders["Retry-After"] = retryAfter;
    return response(status, { error: { code: safeCode, message: status === 429 ? "Too many requests. Wait a moment and try again." : "The sign-in request could not be completed." } }, [], retryHeaders);
  }
  const data = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
  if (action === "challenge") {
    if (data.accepted !== true || typeof data.challengeId !== "string" || !CHALLENGE_ID_PATTERN.test(data.challengeId) || data.retryAfterSeconds !== 60) return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
    return response(upstream.status, { accepted: true, challengeId: data.challengeId, retryAfterSeconds: 60 }, [cookieHeader(FLOW_COOKIE, flowToken!, 600, true, FLOW_COOKIE_PATH)]);
  }
  if (action === "verify") {
    if (typeof data.sessionBearer !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.sessionBearer) || typeof data.csrfToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.csrfToken) || typeof data.expiresAt !== "string" || !Number.isFinite(Date.parse(data.expiresAt))) return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
    const sessionMaxAge = Math.min(86_400, Math.floor((Date.parse(data.expiresAt) - Date.now()) / 1000));
    if (sessionMaxAge <= 0) return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
    return response(200, { authenticated: true, expiresAt: data.expiresAt, sessionBinding: sessionBinding(data.csrfToken, env) }, [cookieHeader(SESSION_COOKIE, data.sessionBearer, sessionMaxAge, true, "/", "Lax"), cookieHeader(CSRF_COOKIE, data.csrfToken, sessionMaxAge, false)]);
  }
  if (action === "session") {
    if (data.authenticated !== true || typeof data.email !== "string" || typeof data.expiresAt !== "string" || !Number.isFinite(Date.parse(data.expiresAt))) return response(401, { error: { code: "CUSTOMER_AUTH_REQUIRED", message: "Sign in again to continue." } });
    const csrf = cookie(request, CSRF_COOKIE);
    if (!csrf) return response(401, { error: { code: "CUSTOMER_AUTH_REQUIRED", message: "Sign in again to continue." } });
    return response(200, { authenticated: true, email: data.email, expiresAt: data.expiresAt, sessionBinding: sessionBinding(csrf, env) });
  }
  return new Response(null, { status: 204, headers: privateHeadersResponseHeaders });
}

const ORDER_REFERENCE_PATTERN = /^[A-Za-z0-9-]{1,40}$/;
const GUEST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeCustomerOrderItem(value: unknown): CustomerOrderItem | undefined {
  if (!isRecord(value)) return undefined;
  const unitPrice = value.unitPriceKobo ?? (isRecord(value.unitPrice) ? value.unitPrice.amountKobo : undefined);
  const lineTotal = value.lineTotalKobo ?? (isRecord(value.lineTotal) ? value.lineTotal.amountKobo : undefined);
  if (typeof value.name !== "string" || typeof value.sku !== "string" || typeof value.size !== "string" || typeof value.color !== "string" || typeof value.quantity !== "number" || !Number.isInteger(value.quantity) || !/^[0-9]+$/.test(String(unitPrice)) || !/^[0-9]+$/.test(String(lineTotal))) return undefined;
  return {
    name: value.name, sku: value.sku, size: value.size, color: value.color, quantity: value.quantity,
    unitPrice: { amountKobo: String(unitPrice), currency: "NGN" },
    lineTotal: { amountKobo: String(lineTotal), currency: "NGN" },
  };
}

function safeCustomerOrderSummary(value: unknown): CustomerOrderSummaryBase | undefined {
  if (!isRecord(value)) return undefined;
  const orderStatuses = new Set<string>(["pending_payment", "paid", "on_hold", "cancelled", "completed"]);
  const fulfilmentStatuses = new Set<string>(["unfulfilled", "processing", "dispatched", "delivered", "returned"]);
  const paymentStatuses = new Set<string>(["pending", "paid", "failed", "cancelled", "disputed", "underpaid", "on_hold"]);
  const productSummary = value.productSummary;
  const deliveryEstimate = value.deliveryEstimate;
  const originalPayment = value.originalPayment;
  const refund = value.refund;
  if (typeof value.reference !== "string" || !ORDER_REFERENCE_PATTERN.test(value.reference) || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) || typeof value.orderStatus !== "string" || !orderStatuses.has(value.orderStatus) || typeof value.fulfilmentStatus !== "string" || !fulfilmentStatuses.has(value.fulfilmentStatus) || !isRecord(value.productTotal) || !/^[0-9]+$/.test(String(value.productTotal.amountKobo)) || !isRecord(value.productPayment) || typeof value.productPayment.status !== "string" || !paymentStatuses.has(value.productPayment.status)) return undefined;
  if (!(originalPayment === null || isRecord(originalPayment) && originalPayment.currency === "NGN" && /^(0|[1-9]\d*)$/.test(String(originalPayment.amountKobo)))
    || !isRecord(refund) || !["not_refunded", "pending", "confirming", "not_completed", "partially_refunded", "refunded", "manual_support"].includes(String(refund.status))
    || !/^(0|[1-9]\d*)$/.test(String(refund.amountConfirmedKobo))
    || !(refund.estimatedArrival === null || refund.estimatedArrival === "5–7 working days")
    || !(refund.request === null || isRecord(refund.request) && ["pending", "confirming", "not_completed"].includes(String(refund.request.status))
      && (refund.request.amountRequestedKobo === null || /^(0|[1-9]\d*)$/.test(String(refund.request.amountRequestedKobo))))) return undefined;
  const itemCount = value.itemCount;
  if (productSummary !== undefined && (!Array.isArray(productSummary) || productSummary.length > 3 || !productSummary.every((item) => isRecord(item) && typeof item.name === "string" && item.name.length <= 240 && typeof item.quantity === "number" && Number.isInteger(item.quantity) && item.quantity >= 1))
    || itemCount !== undefined && (typeof itemCount !== "number" || !Number.isInteger(itemCount) || itemCount < 0)
    || deliveryEstimate !== undefined && !(deliveryEstimate === null || typeof deliveryEstimate === "string" && deliveryEstimate.length <= 120)) return undefined;
  return {
    reference: value.reference, createdAt: value.createdAt, orderStatus: value.orderStatus as OrderStatus,
    fulfilmentStatus: value.fulfilmentStatus as FulfilmentStatus,
    ...(itemCount !== undefined ? { itemCount } : {}),
    productTotal: { amountKobo: String(value.productTotal.amountKobo), currency: "NGN" },
    productPayment: { status: value.productPayment.status as CustomerPaymentStatus },
    originalPayment: originalPayment as CustomerOrderSummaryBase["originalPayment"],
    refund: refund as CustomerOrderSummaryBase["refund"],
    ...(Array.isArray(productSummary) ? { productSummary: productSummary.map((item) => ({ name: (item as { name: string }).name, quantity: (item as { quantity: number }).quantity })) } : {}),
    ...(deliveryEstimate !== undefined ? { deliveryEstimate: deliveryEstimate as string | null } : {}),
  };
}

function safeCustomerOrderResponse(action: "list" | "detail", payload: unknown): unknown {
  if (action === "list") {
    if (!isRecord(payload) || !Array.isArray(payload.items) || !(payload.nextCursor === null || typeof payload.nextCursor === "string" && payload.nextCursor.length <= 1024)) return undefined;
    const items = payload.items.map(safeCustomerOrderSummary);
    if (items.some((item) => item === undefined || item.itemCount === undefined)) return undefined;
    return { items: items as CustomerOrderSummary[], nextCursor: payload.nextCursor } satisfies CustomerOrderListResponse;
  }
  if (!isRecord(payload) || !isRecord(payload.data)) return undefined;
  const summary = safeCustomerOrderSummary(payload.data);
  const items = payload.data.items;
  if (!summary || summary.deliveryEstimate === undefined || !Array.isArray(items)) return undefined;
  const safeItems = items.map(safeCustomerOrderItem);
  if (safeItems.some((item) => item === undefined)) return undefined;
  const detailSummary = { ...summary };
  delete detailSummary.itemCount;
  delete detailSummary.productSummary;
  return { data: { ...detailSummary, items: safeItems as CustomerOrderItem[] } };
}

/** Fixed customer order BFF paths. Credentials stay server-side and responses are always private. */
export async function handleCustomerOrderRequest(
  request: Request,
  action: "list" | "detail" | "claim",
  reference?: string,
  dependencies: CustomerAuthBffDependencies = {},
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  if (env.CUSTOMER_ORDER_ACCESS_ENABLED !== "true") return error(503, "CUSTOMER_AUTH_UNAVAILABLE");
  const method = action === "claim" ? "POST" : "GET";
  const headers = privateHeaders(request, env, method);
  if (headers instanceof Response) return headers;
  const apiOrigin = env.CUSTOMER_API_ORIGIN ?? env.AURAY_API_URL!;
  const session = cookie(request, SESSION_COOKIE);
  if (!session) return error(401, "CUSTOMER_AUTH_REQUIRED");
  const csrf = cookie(request, CSRF_COOKIE);
  if (!csrf || !hasSessionBinding(request, csrf, env)) return error(409, "CUSTOMER_SESSION_CHANGED");
  headers.set("authorization", `Bearer ${session}`);
  let path: string;
  if (action === "list") {
    const url = new URL(request.url);
    for (const key of url.searchParams.keys()) if (key !== "cursor" && key !== "limit") return error(400, "CUSTOMER_ORDER_NOT_FOUND");
    const limit = url.searchParams.get("limit");
    const cursor = url.searchParams.get("cursor");
    if (url.searchParams.getAll("limit").length > 1 || url.searchParams.getAll("cursor").length > 1) return error(400, "CUSTOMER_ORDER_NOT_FOUND");
    const query = new URLSearchParams();
    if (limit !== null) query.set("limit", limit);
    if (cursor !== null) query.set("cursor", cursor);
    path = `/v1/customer/orders${query.size ? `?${query}` : ""}`;
  } else {
    if (!reference || !ORDER_REFERENCE_PATTERN.test(reference)) return error(404, "CUSTOMER_ORDER_NOT_FOUND");
    path = action === "claim" ? `/v1/customer/orders/${encodeURIComponent(reference)}/claim` : `/v1/customer/orders/${encodeURIComponent(reference)}`;
  }
  if (action === "claim") {
    if (!csrf || request.headers.get("x-csrf-token") !== csrf) return error(403, "CSRF_INVALID");
    headers.set("x-csrf-token", csrf);
    const receiptCookie = cookie(request, `auray_receipt_${reference}`);
    const authorization = request.headers.get("authorization");
    const fragmentToken = authorization && /^Bearer [A-Za-z0-9_-]{43}$/.test(authorization) ? authorization.slice(7) : undefined;
    const guestToken = receiptCookie ?? fragmentToken;
    if (!guestToken || !GUEST_TOKEN_PATTERN.test(guestToken)) return error(404, "CUSTOMER_ORDER_NOT_FOUND");
    headers.set("x-guest-order-token", guestToken);
  }
  let upstream: Response;
  try {
    upstream = await (dependencies.fetcher ?? fetch)(new URL(path, `${apiOrigin}/`), {
      method, headers, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch { return error(503, "CUSTOMER_AUTH_UNAVAILABLE"); }
  if (upstream.status === 204) return action === "claim"
    ? new Response(null, { status: 204, headers: privateHeadersResponseHeaders })
    : error(503, "CUSTOMER_AUTH_UNAVAILABLE");
  let payload: unknown;
  try { payload = await upstream.json(); } catch { return error(503, "CUSTOMER_AUTH_UNAVAILABLE"); }
  if (!upstream.ok) {
    const status = upstream.status === 404 ? 404 : action === "claim" && upstream.status === 409 ? 409 : action === "claim" && upstream.status === 422 ? 422 : upstream.status === 401 ? 401 : upstream.status === 429 ? 429 : 503;
    const code = status === 404 ? "CUSTOMER_ORDER_NOT_FOUND" : status === 409 || status === 422 ? "CUSTOMER_CLAIM_UNAVAILABLE" : status === 401 ? "CUSTOMER_AUTH_REQUIRED" : status === 429 ? "RATE_LIMITED" : "CUSTOMER_AUTH_UNAVAILABLE";
    const result = response(status, { error: { code, message: "The order could not be accessed." } }, [], status === 429 && upstream.headers.get("retry-after") ? { "Retry-After": upstream.headers.get("retry-after")! } : {});
    return result;
  }
  if (action === "claim") return response(upstream.status, {});
  const safePayload = safeCustomerOrderResponse(action, payload);
  return safePayload === undefined ? error(503, "CUSTOMER_AUTH_UNAVAILABLE") : response(upstream.status, safePayload);
}

function randomFlowToken(): string {
  return randomBytes(32).toString("base64url");
}
