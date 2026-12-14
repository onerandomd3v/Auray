import { adminError, adminJson, callAdminApi, isAdminApiResult, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

const referencePattern = /^[A-Za-z0-9-]{1,40}$/;

export async function listOrdersRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  const params = new URL(request.url).searchParams;
  const allowed = new Set(["page", "pageSize", "q", "orderStatus", "productPaymentStatus"]);
  if ([...params.keys()].some((key) => !allowed.has(key))) return adminError(400, "ORDER_QUERY_INVALID");
  const query = new URLSearchParams();
  for (const key of ["page", "pageSize", "q", "orderStatus", "productPaymentStatus"] as const) {
    for (const value of params.getAll(key)) query.append(key, value);
  }
  const path = `/v1/admin/orders${query.size ? `?${query.toString()}` : ""}`;
  const result = await callAdminApi(request, path, "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function fulfilmentQueueRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  const params = new URL(request.url).searchParams;
  const allowed = new Set(["status", "page", "pageSize"]);
  if ([...params.keys()].some((key) => !allowed.has(key) || params.getAll(key).length !== 1)) return adminError(400, "ORDER_QUERY_INVALID");
  const query = new URLSearchParams();
  for (const key of ["status", "page", "pageSize"] as const) { const value = params.get(key); if (value !== null) query.set(key, value); }
  const path = `/v1/admin/orders/fulfilment-queue${query.size ? `?${query.toString()}` : ""}`;
  const result = await callAdminApi(request, path, "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function getOrderRoute(request: Request, reference: string, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  if (!referencePattern.test(reference)) return adminError(400, "ORDER_REFERENCE_INVALID");
  const result = await callAdminApi(request, `/v1/admin/orders/${encodeURIComponent(reference)}`, "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}
