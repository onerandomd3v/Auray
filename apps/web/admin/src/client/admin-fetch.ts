export class AdminHttpError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = "AdminHttpError";
  }
}

function csrfCookie(): string | null {
  if (typeof document === "undefined") return null;
  const prefix = "__Host-auray-admin-csrf=";
  const entry = document.cookie.split(";").map((value) => value.trim()).find((value) => value.startsWith(prefix));
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : null;
}

export async function adminFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!path.startsWith("/api/admin/") || path.startsWith("//") || path.includes("\\") || path.includes("#"))
    throw new AdminHttpError("The owner route is unavailable.", 404, "ADMIN_ROUTE_UNAVAILABLE");
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET" && method !== "HEAD") {
    const csrf = csrfCookie();
    if (!csrf) throw new AdminHttpError("Your owner session could not be verified. Sign in again.", 401, "OWNER_SESSION_REQUIRED");
    headers.set("x-csrf-token", csrf);
    if (!(typeof FormData !== "undefined" && init.body instanceof FormData)) headers.set("content-type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(path, { ...init, method, headers, credentials: "same-origin", cache: "no-store", redirect: "error" });
  } catch {
    throw new AdminHttpError("The owner service is temporarily unavailable.", 503, "ADMIN_SERVICE_UNAVAILABLE");
  }
  let payload: unknown;
  try { payload = await response.json(); } catch { payload = null; }
  if (response.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    window.location.assign(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  }
  if (!response.ok) {
    const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
    const error = typeof root.error === "object" && root.error !== null ? root.error as Record<string, unknown> : root;
    const code = typeof error.code === "string" ? error.code : "OWNER_REQUEST_FAILED";
    const message = typeof error.message === "string" ? error.message : "The owner request could not be completed.";
    throw new AdminHttpError(message, response.status, code);
  }
  return payload as T;
}

export function apiData<T>(payload: unknown): T {
  if (typeof payload === "object" && payload !== null && Object.hasOwn(payload, "data"))
    return (payload as Record<string, unknown>).data as T;
  return payload as T;
}
