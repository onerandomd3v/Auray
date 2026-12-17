import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export const adminCookieNames = {
  session: "__Host-auray-admin",
  challenge: "__Host-auray-admin-challenge",
  recovery: "__Host-auray-admin-recovery",
  csrf: "__Host-auray-admin-csrf",
} as const;
export const ADMIN_SESSION_IDLE_TIMEOUT_SECONDS = 12 * 60 * 60;
export const ADMIN_API_REQUEST_TIMEOUT_MS = 30_000;

export type AdminCredentialKind = "none" | "challenge" | "session" | "recovery";
export type AdminBffDependencies = Readonly<{
  env?: NodeJS.ProcessEnv;
  fetcher?: typeof fetch;
}>;

const allowedRoutes = [
  /^\/v1\/admin\/auth\/(?:login|mfa\/verify|mfa\/recovery|mfa\/recovery-enrollment|mfa\/recovery-enrollment\/confirm|mfa\/recovery-codes\/rotate|session|logout|password\/(?:forgot|reset|change)|email\/(?:change|verify))$/,
  /^\/v1\/admin\/catalog\/(?:categories|categories\/[0-9a-f-]{36}|products|products\/[0-9a-f-]{36}|products\/[0-9a-f-]{36}\/variants|variants\/[0-9a-f-]{36})$/i,
  /^\/v1\/admin\/catalog\/categories\/[0-9a-f-]{36}\/subcategories$/i,
  /^\/v1\/admin\/catalog\/products\/[0-9a-f-]{36}\/status$/i,
  /^\/v1\/admin\/catalog\/products\/[0-9a-f-]{36}\/media$/i,
  /^\/v1\/admin\/catalog\/media\/[0-9a-f-]{36}$/i,
  /^\/v1\/admin\/policies\/(?:current|draft|draft\/preview|publish|history|history\/[0-9a-f-]{36})$/i,
  /^\/v1\/admin\/settings\/business$/i,
  /^\/v1\/admin\/orders\/[A-Za-z0-9-]{1,40}\/(?:fulfilment(?:\/history)?|delivery-quotes(?:\/[0-9a-f-]{36}\/status)?|delivery-payment-events)$/i,
  /^\/v1\/admin\/orders$/i,
  /^\/v1\/admin\/orders\/fulfilment-queue$/i,
  /^\/v1\/admin\/orders\/[A-Za-z0-9-]{1,40}$/i,
  /^\/v1\/admin\/customers$/i,
  /^\/v1\/admin\/customers\/correction-targets$/i,
  /^\/v1\/admin\/customers\/[0-9a-f-]{36}$/i,
  /^\/v1\/admin\/analytics\/(?:overview|trends|products|inventory|recent-orders)$/i,
  /^\/v1\/admin\/mcp\/(?:state|integrations|activity|access|writes|actions|actions\/activity)$/i,
  /^\/v1\/admin\/mcp\/actions\/[0-9a-f-]{36}(?:\/decision)?$/i,
  /^\/v1\/admin\/mcp\/interactions\/[A-Za-z0-9_-]{12,128}$/,
  /^\/v1\/admin\/mcp\/integrations\/[0-9a-f-]{36}(?:\/scopes)?$/i,
  /^\/v1\/admin\/orders\/[A-Za-z0-9-]{1,40}\/customer-association\/correction$/i,
  /^\/v1\/admin\/refunds\/review\/[0-9a-f-]{36}\/history$/i,
  /^\/v1\/admin\/refunds\/review$/i,
  /^\/v1\/admin\/refunds(?:\/[0-9a-f-]{36}(?:\/reconcile)?)?$/i,
  /^\/v1\/policies\/current$/,
];
const businessSettingsFields = new Set(["expectedVersion", "businessName", "supportEmail", "supportPhone", "whatsappUrl", "businessAddress"]);

function safeBusinessSettingsFieldErrors(value: unknown): Array<{ path: string; code: string; message: string }> {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate.path !== "string" || !businessSettingsFields.has(candidate.path)) return [];
    const code = typeof candidate.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(candidate.code)
      ? candidate.code
      : "INVALID_VALUE";
    return [{ path: candidate.path, code, message: "Invalid value." }];
  });
}

export function isAllowedAdminApiPath(path: string): boolean {
  const [pathname, query, ...extra] = path.split("?");
  if (!pathname || extra.length > 0 || path.includes("\\") || path.includes("#") || !allowedRoutes.some((route) => route.test(pathname))) return false;
  if (query === undefined) return true;
  if (!query || query.length > 16_384) return false;
  const params = new URLSearchParams(query);
  const allowed = pathname === "/v1/admin/catalog/products"
    ? new Set(["limit", "cursor", "q", "categoryId", "status"])
    : pathname === "/v1/admin/policies/history"
      ? new Set(["beforeVersion"])
      : pathname === "/v1/admin/orders/fulfilment-queue"
        ? new Set(["status", "page", "pageSize"])
      : pathname === "/v1/admin/orders"
        ? new Set(["page", "pageSize", "q", "orderStatus", "productPaymentStatus"])
      : pathname === "/v1/admin/customers" || pathname === "/v1/admin/customers/correction-targets" || /^\/v1\/admin\/customers\/[0-9a-f-]{36}$/i.test(pathname)
        ? new Set(["page", "pageSize", ...(pathname === "/v1/admin/customers" || pathname === "/v1/admin/customers/correction-targets" ? ["q"] : []), ...(pathname === "/v1/admin/customers/correction-targets" ? ["excludeCustomerId"] : [])])
      : /^\/v1\/admin\/analytics\/(?:overview|trends|products)$/.test(pathname)
        ? new Set(pathname.endsWith("/trends") ? ["period", "from", "to", "grain"] : pathname.endsWith("/products") ? ["period", "from", "to", "sort", "limit"] : ["period", "from", "to"])
      : /^\/v1\/admin\/analytics\/(?:inventory|recent-orders)$/.test(pathname)
        ? new Set(["limit"])
      : pathname.startsWith("/v1/admin/mcp/")
        ? new Set<string>()
      : pathname === "/v1/admin/refunds/review" || /^\/v1\/admin\/refunds\/review\/[0-9a-f-]{36}\/history$/i.test(pathname)
        ? new Set(["cursor"])
      : new Set<string>();
  const keys = [...params.keys()];
  const uniqueAllowed = keys.every((key, index) => allowed.has(key) && params.getAll(key).length === 1 && keys.indexOf(key) === index);
  if (!uniqueAllowed) return false;
  if (/^\/v1\/admin\/analytics\/(?:overview|trends|products)$/.test(pathname)) {
    const hasPeriod = params.has("period"); const hasFrom = params.has("from"); const hasTo = params.has("to");
    if (hasPeriod && (hasFrom || hasTo) || hasFrom !== hasTo) return false;
    if (hasPeriod && !["today", "this_week", "this_month", "last_7_days", "last_30_days"].includes(params.get("period") ?? "")) return false;
    if (hasFrom && (!validLocalDate(params.get("from")) || !validLocalDate(params.get("to")) || !withinDateRange(params.get("from")!, params.get("to")!) || !isTodayOrEarlierInLagos(params.get("to")!))) return false;
    if (pathname.endsWith("/trends") && params.has("grain") && !["day", "week", "month"].includes(params.get("grain") ?? "")) return false;
    if (pathname.endsWith("/products") && params.has("sort") && !["revenue", "units"].includes(params.get("sort") ?? "")) return false;
    if (pathname.endsWith("/products") && params.has("limit") && (!/^[1-9]\d?$/.test(params.get("limit") ?? "") || Number(params.get("limit")) > 10)) return false;
    if (pathname.endsWith("/trends") && params.has("grain") && hasFrom) {
      const days = (Date.parse(`${params.get("to")}T00:00:00.000Z`) - Date.parse(`${params.get("from")}T00:00:00.000Z`)) / 86_400_000 + 1;
      const grain = params.get("grain");
      if (grain === "day" && days > 62 || grain === "week" && days > 180) return false;
    }
    return true;
  }
  if (/^\/v1\/admin\/analytics\/(?:inventory|recent-orders)$/.test(pathname))
    return !params.has("limit") || /^[1-9]\d?$/.test(params.get("limit") ?? "") && Number(params.get("limit")) <= 10;
  if (pathname === "/v1/admin/policies/history") return /^[1-9]\d{0,15}$/.test(params.get("beforeVersion") ?? "") && Number.isSafeInteger(Number(params.get("beforeVersion")));
  if (pathname === "/v1/admin/orders") {
    const page = params.get("page"); const pageSize = params.get("pageSize"); const q = params.get("q");
    const orderStatus = params.get("orderStatus"); const paymentStatus = params.get("productPaymentStatus");
    return (page === null || /^[1-9]\d{0,6}$/.test(page) && Number(page) <= 1_000_000) &&
      (pageSize === null || /^[1-9]\d{0,2}$/.test(pageSize) && Number(pageSize) <= 100) &&
      (q === null || q.length <= 120 && !q.includes("\0")) &&
      (orderStatus === null || ["pending", "confirmed", "completed", "on_hold", "cancelled"].includes(orderStatus)) &&
      (paymentStatus === null || ["pending", "paid", "partially_refunded", "refund_pending", "refunded", "failed", "cancelled", "disputed", "underpaid", "on_hold"].includes(paymentStatus));
  }
  if (pathname === "/v1/admin/customers" || pathname === "/v1/admin/customers/correction-targets" || /^\/v1\/admin\/customers\/[0-9a-f-]{36}$/i.test(pathname)) {
    const page = params.get("page"); const pageSize = params.get("pageSize"); const q = params.get("q");
    const excludeCustomerId = params.get("excludeCustomerId");
    return (page === null || /^[1-9]\d{0,6}$/.test(page) && Number(page) <= 1_000_000) &&
      (pageSize === null || /^[1-9]\d{0,2}$/.test(pageSize) && Number(pageSize) <= 100) &&
      (q === null || (pathname === "/v1/admin/customers" || pathname === "/v1/admin/customers/correction-targets") && q.length <= 120 && !q.includes("\0")) &&
      (excludeCustomerId === null || pathname === "/v1/admin/customers/correction-targets" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(excludeCustomerId));
  }
  if (pathname === "/v1/admin/orders/fulfilment-queue") {
    const page = params.get("page"); const pageSize = params.get("pageSize"); const status = params.get("status");
    return (page === null || /^[1-9]\d{0,6}$/.test(page) && Number(page) <= 1_000_000) &&
      (pageSize === null || /^[1-9]\d{0,2}$/.test(pageSize) && Number(pageSize) <= 100) &&
      (status === null || ["unfulfilled", "processing", "dispatched", "delivered", "returned"].includes(status));
  }
  if (pathname === "/v1/admin/refunds/review" || /^\/v1\/admin\/refunds\/review\/[0-9a-f-]{36}\/history$/i.test(pathname)) {
    const cursor = params.get("cursor");
    return cursor === null || cursor.length <= 80 && /^[A-Za-z0-9_-]+$/.test(cursor);
  }
  for (const [key, value] of params) {
    if (key === "limit" && (!/^\d{1,3}$/.test(value) || Number(value) < 1 || Number(value) > 100)) return false;
    if (key === "q" && (value.length > 120 || value.includes("\0"))) return false;
    if (key === "categoryId" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) return false;
    if (key === "status" && !["draft", "published", "archived"].includes(value)) return false;
    if (key === "cursor" && (value.length > 16_384 || !/^[A-Za-z0-9_-]+$/.test(value))) return false;
  }
  return true;
}

function validLocalDate(value: string | null): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function isTodayOrEarlierInLagos(value: string): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).map(({ type, value: part }) => [type, part]));
  return value <= `${parts.year}-${parts.month}-${parts.day}`;
}
function withinDateRange(from: string, to: string): boolean {
  const days = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000 + 1;
  return Number.isInteger(days) && days >= 1 && days <= 366;
}

function decodeKey(value: string | undefined): Buffer | null {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === 32 && bytes.toString("base64url") === value ? bytes : null;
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

function exactOrigin(value: string | undefined, production: boolean, allowComposePrivateApi = false): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.origin !== value || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") return null;
    if (production && parsed.protocol !== "https:" && !(allowComposePrivateApi && parsed.origin === "http://api:4000")) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const item of header.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    const value = item.slice(separator + 1).trim();
    try { return decodeURIComponent(value); } catch { return null; }
  }
  return null;
}

function cookie(name: string, value: string, maxAge: number, httpOnly: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; Secure; SameSite=Strict${httpOnly ? "; HttpOnly" : ""}`;
}

export function setAdminCookies(response: Response, changes: ReadonlyArray<Readonly<{ name: keyof typeof adminCookieNames; value: string | null; maxAge?: number }>>): Response {
  for (const change of changes) {
    const httpOnly = change.name !== "csrf";
    response.headers.append("set-cookie", cookie(adminCookieNames[change.name], change.value ?? "", change.value ? change.maxAge ?? 43_200 : 0, httpOnly));
  }
  return response;
}

export function adminJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

export function adminError(status: number, code: string, message = "The owner request could not be completed."): Response {
  return adminJson({ error: { code, message } }, status);
}

export async function readJsonObject(request: Request, maximumBytes = 16_384): Promise<Record<string, unknown> | Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return adminError(415, "CONTENT_TYPE_UNSUPPORTED", "Send a JSON request.");
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maximumBytes)) return adminError(413, "REQUEST_TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) return adminError(400, "REQUEST_INVALID");
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      if (bytesRead > maximumBytes) {
        await reader.cancel();
        return adminError(413, "REQUEST_TOO_LARGE");
      }
      chunks.push(value);
    }
  } catch {
    return adminError(400, "REQUEST_INVALID");
  }
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))); }
  catch { return adminError(400, "REQUEST_INVALID"); }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return adminError(400, "REQUEST_INVALID");
    return parsed as Record<string, unknown>;
  } catch {
    return adminError(400, "REQUEST_INVALID");
  }
}

function exactKeys(body: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(body).every((key) => allowed.includes(key));
}

function validCsrf(request: Request): string | null {
  const cookieToken = readCookie(request, adminCookieNames.csrf);
  const headerToken = request.headers.get("x-csrf-token");
  if (!cookieToken || !headerToken || !/^[A-Za-z0-9_-]{43}$/.test(cookieToken) || !/^[A-Za-z0-9_-]{43}$/.test(headerToken)) return null;
  const cookieBytes = Buffer.from(cookieToken);
  const headerBytes = Buffer.from(headerToken);
  if (cookieBytes.length !== headerBytes.length || !timingSafeEqual(cookieBytes, headerBytes)) return null;
  return headerToken;
}

function credentialFor(request: Request, kind: AdminCredentialKind): string | null {
  if (kind === "none") return null;
  const name = kind === "session" ? adminCookieNames.session : kind === "challenge" ? adminCookieNames.challenge : adminCookieNames.recovery;
  return readCookie(request, name);
}

export type AdminApiResult = Readonly<{ status: number; payload: unknown }>;

export async function callAdminApi(
  request: Request,
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  credentialKind: AdminCredentialKind,
  body?: unknown,
  dependencies: AdminBffDependencies = {},
): Promise<AdminApiResult | Response> {
  const env = dependencies.env ?? process.env;
  const production = env.NODE_ENV === "production";
  const apiOrigin = exactOrigin(env.ADMIN_API_ORIGIN, production, true);
  const publicOrigin = exactOrigin(env.ADMIN_PUBLIC_ORIGIN, production);
  if (!apiOrigin || !publicOrigin) return adminError(503, "ADMIN_INTEGRATION_UNAVAILABLE", "The authenticated owner service is not configured.");
  const privateNetworkVerified = env.ADMIN_API_PRIVATE_NETWORK_VERIFIED === "true";
  const httpsTransportVerified = env.ADMIN_API_HTTPS_TRANSPORT_VERIFIED === "true" && apiOrigin.startsWith("https://");
  if (production && !privateNetworkVerified && !httpsTransportVerified)
    return adminError(503, "ADMIN_INTEGRATION_UNAVAILABLE", "The owner API transport has not been verified.");
  if (!isAllowedAdminApiPath(path)) return adminError(404, "ADMIN_ROUTE_UNAVAILABLE", "The requested owner operation is unavailable.");
  if (method !== "GET" && request.headers.get("origin") !== publicOrigin) return adminError(403, "ORIGIN_INVALID", "Refresh the page and try again.");

  let csrf: string | null = null;
  if (method !== "GET") {
    if (!new Set(["/v1/admin/auth/login", "/v1/admin/auth/password/forgot", "/v1/admin/auth/password/reset", "/v1/admin/auth/email/verify"]).has(path)) {
      csrf = validCsrf(request);
      if (!csrf) return adminError(403, "CSRF_INVALID", "Refresh the page and try again.");
    }
  }

  const bffKeyId = env.ADMIN_BFF_KEY_ID;
  const bffKey = decodeKey(env.ADMIN_BFF_KEY);
  const clientHmacKey = decodeKey(env.ADMIN_CLIENT_ID_HMAC_KEY);
  if (!bffKeyId || !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(bffKeyId) || !bffKey || !clientHmacKey)
    return adminError(503, "ADMIN_INTEGRATION_UNAVAILABLE", "The authenticated owner service is not configured.");

  const headers = new Headers({
    accept: "application/json",
    "x-auray-bff-key-id": bffKeyId,
    "x-auray-bff-key": bffKey.toString("base64url"),
  });
  const credential = credentialFor(request, credentialKind);
  if (credentialKind !== "none" && (!credential || !/^[A-Za-z0-9_-]{43}$/.test(credential))) return adminError(401, "OWNER_SESSION_REQUIRED", "Sign in again to continue.");
  if (credentialKind === "session" && credential) headers.set("authorization", `Bearer ${credential}`);
  if (credentialKind === "challenge" && credential && body && typeof body === "object" && !Array.isArray(body))
    body = { ...(body as Record<string, unknown>), challengeToken: credential };
  if (credentialKind === "recovery" && credential) headers.set("authorization", `Recovery ${credential}`);
  if (csrf) headers.set("x-csrf-token", csrf);

  if (method !== "GET") {
    const origin = request.headers.get("origin");
    if (origin) headers.set("origin", origin);
  }

  const requiresClientIdentity = /^\/v1\/admin\/auth\/(?:login|mfa\/verify|mfa\/recovery|mfa\/recovery-enrollment(?:\/confirm)?|mfa\/recovery-codes\/rotate|password\/(?:forgot|reset|change)|email\/(?:change|verify))$/.test(path);
  if (requiresClientIdentity) {
    const identitySource = env.ADMIN_TRUSTED_CLIENT_ADDRESS_SOURCE ?? "signed-proxy";
    const addressHeader = identitySource === "vercel"
      ? "x-vercel-forwarded-for"
      : env.ADMIN_TRUSTED_CLIENT_ADDRESS_HEADER ?? "x-auray-client-address";
    const normalizedAddressHeader = addressHeader.trim().toLowerCase();
    if ((identitySource !== "signed-proxy" && identitySource !== "vercel") ||
        (identitySource === "vercel" && env.VERCEL !== "1") ||
        !/^x-[a-z0-9-]+$/.test(normalizedAddressHeader) || ["x-forwarded-for", "x-real-ip", "x-auray-client-id", "x-auray-bff-key", "x-auray-bff-key-id", "authorization"].includes(normalizedAddressHeader))
      return adminError(503, "ADMIN_INTEGRATION_UNAVAILABLE", "Trusted client identity is not configured.");
    const address = request.headers.get(normalizedAddressHeader) ?? (env.NODE_ENV === "development" ? "127.0.0.1" : null);
    if (!address || isIP(address) === 0) return adminError(503, "ADMIN_INTEGRATION_UNAVAILABLE", "Trusted client identity is not configured.");
    const normalizedAddress = canonicalClientAddress(address);
    if (production) {
      const proxyKey = decodeKey(env.ADMIN_TRUSTED_PROXY_HMAC_KEY);
      const signature = identitySource === "vercel"
        ? proxyKey && createHmac("sha256", proxyKey).update(`auray-admin-proxy-address-v1\0${normalizedAddress}`).digest("base64url")
        : request.headers.get("x-auray-client-address-signature");
      if (!proxyKey || !signature || !/^[A-Za-z0-9_-]{43}$/.test(signature))
        return adminError(503, "ADMIN_INTEGRATION_UNAVAILABLE", "Trusted proxy identity is not configured.");
      const expected = createHmac("sha256", proxyKey).update(`auray-admin-proxy-address-v1\0${normalizedAddress}`).digest();
      const supplied = Buffer.from(signature, "base64url");
      if (supplied.length !== expected.length || supplied.toString("base64url") !== signature || !timingSafeEqual(supplied, expected))
        return adminError(503, "ADMIN_INTEGRATION_UNAVAILABLE", "Trusted proxy identity is not configured.");
    }
    const clientId = createHmac("sha256", clientHmacKey).update(`auray-admin-client-v1\0${normalizedAddress}`).digest("base64url");
    headers.set("x-auray-client-id", clientId);
  }

  const multipart = typeof FormData !== "undefined" && body instanceof FormData;
  const contentHeaders: Record<string, string> = method === "GET" || method === "DELETE" || multipart ? {} : { "content-type": "application/json" };
  let upstream: Response;
  try {
    upstream = await (dependencies.fetcher ?? fetch)(new URL(path, `${apiOrigin}/`), {
      method,
      headers: new Headers({ ...Object.fromEntries(headers), ...contentHeaders }),
      body: method === "GET" || method === "DELETE" ? undefined : multipart ? body as FormData : JSON.stringify(body ?? {}),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(ADMIN_API_REQUEST_TIMEOUT_MS),
    });
  } catch {
    return adminError(503, "ADMIN_SERVICE_UNAVAILABLE", "The owner service is temporarily unavailable.");
  }

  let payload: unknown;
  try { payload = await upstream.json(); }
  catch {
    if (upstream.status >= 200 && upstream.status < 300)
      return adminError(503, "ADMIN_SERVICE_UNAVAILABLE", "The owner service is temporarily unavailable.");
    payload = null;
  }
  if (upstream.status >= 200 && upstream.status < 300) return { status: upstream.status, payload };
  const bodyRecord = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
  const errorRecord = typeof bodyRecord.error === "object" && bodyRecord.error !== null ? bodyRecord.error as Record<string, unknown> : bodyRecord;
  const candidateCode = typeof errorRecord.code === "string" && /^[A-Z0-9_]{1,64}$/.test(errorRecord.code) ? errorRecord.code : "OWNER_REQUEST_FAILED";
  const safeMessages: Record<number, string> = {
    400: "Review the entered information and try again.",
    401: "Your owner session could not be verified. Sign in again.",
    403: "This request could not be verified. Refresh the page and try again.",
    404: "The requested owner record could not be found.",
    409: "This change conflicts with current data. Refresh and review the latest values.",
    422: "Review the entered information and try again.",
    429: "Too many requests. Wait a moment and try again.",
  };
  const variantWrite = /^\/v1\/admin\/catalog\/(?:products\/[0-9a-f-]{36}\/variants|variants\/[0-9a-f-]{36})$/i.test(path);
  const variantConflictCode = upstream.status === 409 && variantWrite &&
      (candidateCode === "SKU_CONFLICT" || candidateCode === "VARIANT_OPTIONS_CONFLICT")
    ? candidateCode
    : null;
  const emailConflictCode = upstream.status === 409 && /^\/v1\/admin\/auth\/email\/(?:change|verify)$/.test(path) &&
      (candidateCode === "LOGIN_EMAIL_IN_USE" || candidateCode === "LOGIN_EMAIL_UNCHANGED")
    ? candidateCode
    : null;
  const safeCode = candidateCode === "SKU_CONFLICT" || candidateCode === "VARIANT_OPTIONS_CONFLICT"
    ? variantConflictCode ?? "OWNER_REQUEST_FAILED"
    : candidateCode;
  const error: Record<string, unknown> = {
    code: emailConflictCode ?? safeCode,
    message: emailConflictCode === "LOGIN_EMAIL_IN_USE"
      ? "That email address is already assigned to an Admin account. Enter a different address."
      : emailConflictCode === "LOGIN_EMAIL_UNCHANGED"
        ? "Enter an email address different from the current Admin login email."
        : variantConflictCode === "SKU_CONFLICT"
      ? "That SKU is already in use. Enter a different SKU and try again."
      : variantConflictCode === "VARIANT_OPTIONS_CONFLICT"
        ? "A variant with this size and colour already exists for this product. Change the size or colour."
        : safeMessages[upstream.status] ?? "The owner service is temporarily unavailable.",
  };
  if (path === "/v1/admin/settings/business" && candidateCode === "BUSINESS_SETTINGS_VERSION_CONFLICT" &&
      (errorRecord.currentVersion === null || Number.isSafeInteger(errorRecord.currentVersion) && Number(errorRecord.currentVersion) >= 1))
    error.currentVersion = errorRecord.currentVersion;
  if (/^\/v1\/admin\/orders\/[A-Za-z0-9-]{1,40}\/fulfilment$/i.test(path) && candidateCode === "ORDER_VERSION_CONFLICT" &&
      typeof errorRecord.currentVersion === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(errorRecord.currentVersion))
    error.currentVersion = errorRecord.currentVersion;
  if (path === "/v1/admin/settings/business" && upstream.status === 422 && candidateCode === "VALIDATION_FAILED") {
    const fieldErrors = safeBusinessSettingsFieldErrors(errorRecord.fieldErrors);
    if (fieldErrors.length > 0) error.fieldErrors = fieldErrors;
  }
  return { status: upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502, payload: { error } };
}

export function isAdminApiResult(value: AdminApiResult | Response): value is AdminApiResult {
  return !(value instanceof Response);
}

export function apiPayloadData(payload: unknown): unknown {
  if (typeof payload === "object" && payload !== null && Object.hasOwn(payload, "data")) return (payload as Record<string, unknown>).data;
  return payload;
}

export function appendAdminCookies(response: Response, changes: ReadonlyArray<Readonly<{ name: keyof typeof adminCookieNames; value: string | null; maxAge?: number }>>): Response {
  return setAdminCookies(response, changes);
}

export function clearAdminCookies(response: Response): Response {
  return setAdminCookies(response, [
    { name: "session", value: null },
    { name: "challenge", value: null },
    { name: "recovery", value: null },
    { name: "csrf", value: null },
  ]);
}

/** Refresh the browser credential pair only after an authenticated API call succeeds. */
export function refreshAdminSessionCookies(response: Response, request: Request, upstreamStatus: number): Response {
  if (upstreamStatus < 200 || upstreamStatus >= 300) return response;
  const session = readCookie(request, adminCookieNames.session);
  const csrf = readCookie(request, adminCookieNames.csrf);
  if (!session || !/^[A-Za-z0-9_-]{43}$/.test(session) || !csrf || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) return response;
  return setAdminCookies(response, [
    { name: "session", value: session, maxAge: ADMIN_SESSION_IDLE_TIMEOUT_SECONDS },
    { name: "csrf", value: csrf, maxAge: ADMIN_SESSION_IDLE_TIMEOUT_SECONDS },
  ]);
}

export function jsonValue(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

export function onlyKeys(body: Record<string, unknown>, keys: readonly string[]): boolean {
  return exactKeys(body, keys);
}

export function csrfToken(request: Request): string | null {
  return validCsrf(request);
}

export function readAdminCookie(request: Request, name: keyof typeof adminCookieNames): string | null {
  return readCookie(request, adminCookieNames[name]);
}
