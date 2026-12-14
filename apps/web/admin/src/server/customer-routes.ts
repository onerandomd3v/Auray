import { adminError, adminJson, callAdminApi, isAdminApiResult, readJsonObject, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REFERENCE = /^[A-Za-z0-9-]{1,40}$/;
const REASONS = new Set(["INCORRECT_ASSOCIATION", "SHARED_CONTACT", "CUSTOMER_REQUEST", "OPERATOR_REVIEW"]);
function validPositiveQuery(value: string | null, maximum: number): boolean {
  return value === null || /^[1-9]\d*$/.test(value) && Number(value) <= maximum;
}

export async function listCustomersRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some((key) => !["page", "pageSize", "q"].includes(key)) || [...params.keys()].some((key) => params.getAll(key).length !== 1)) return adminError(400, "CUSTOMER_QUERY_INVALID");
  const q = params.get("q");
  if (!validPositiveQuery(params.get("page"), 10_000) || !validPositiveQuery(params.get("pageSize"), 100) || q !== null && (q.length > 120 || q.includes("\0"))) return adminError(400, "CUSTOMER_QUERY_INVALID");
  const query = new URLSearchParams();
  for (const key of ["page", "pageSize", "q"] as const) { const value = params.get(key); if (value !== null) query.set(key, value); }
  const result = await callAdminApi(request, `/v1/admin/customers${query.size ? `?${query.toString()}` : ""}`, "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function listCustomerCorrectionTargetsRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some((key) => !["page", "pageSize", "q", "excludeCustomerId"].includes(key)) || [...params.keys()].some((key) => params.getAll(key).length !== 1)) return adminError(400, "CUSTOMER_QUERY_INVALID");
  const q = params.get("q"); const excludeCustomerId = params.get("excludeCustomerId");
  if (!validPositiveQuery(params.get("page"), 10_000) || !validPositiveQuery(params.get("pageSize"), 100) || q !== null && (q.length > 120 || q.includes("\0")) || excludeCustomerId !== null && !UUID.test(excludeCustomerId)) return adminError(400, "CUSTOMER_QUERY_INVALID");
  const query = new URLSearchParams();
  for (const key of ["page", "pageSize", "q", "excludeCustomerId"] as const) { const value = params.get(key); if (value !== null) query.set(key, value); }
  const result = await callAdminApi(request, `/v1/admin/customers/correction-targets${query.size ? `?${query.toString()}` : ""}`, "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function getCustomerRoute(request: Request, customerId: string, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  if (!UUID.test(customerId)) return adminError(404, "CUSTOMER_NOT_FOUND");
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some((key) => !["page", "pageSize"].includes(key)) || [...params.keys()].some((key) => params.getAll(key).length !== 1)) return adminError(400, "CUSTOMER_QUERY_INVALID");
  if (!validPositiveQuery(params.get("page"), 10_000) || !validPositiveQuery(params.get("pageSize"), 100)) return adminError(400, "CUSTOMER_QUERY_INVALID");
  const query = new URLSearchParams();
  for (const key of ["page", "pageSize"] as const) { const value = params.get(key); if (value !== null) query.set(key, value); }
  const result = await callAdminApi(request, `/v1/admin/customers/${customerId}${query.size ? `?${query.toString()}` : ""}`, "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function correctCustomerAssociationRoute(request: Request, orderReference: string, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "POST") return adminError(405, "METHOD_NOT_ALLOWED");
  if (!REFERENCE.test(orderReference)) return adminError(404, "ORDER_NOT_FOUND");
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const keys = Object.keys(body);
  const create = body.action === "create_separate_profile";
  const invalid = keys.some((key) => !["expectedCustomerId", "targetCustomerId", "action", "reasonCode"].includes(key)) ||
    !(body.expectedCustomerId === null || typeof body.expectedCustomerId === "string" && UUID.test(body.expectedCustomerId)) ||
    typeof body.reasonCode !== "string" || !REASONS.has(body.reasonCode) ||
    (create ? body.targetCustomerId !== undefined : typeof body.targetCustomerId !== "string" || !UUID.test(body.targetCustomerId)) ||
    (body.action !== undefined && !create);
  if (invalid) return adminError(400, "CUSTOMER_ASSOCIATION_CORRECTION_INVALID");
  const result = await callAdminApi(request, `/v1/admin/orders/${encodeURIComponent(orderReference)}/customer-association/correction`, "POST", "session", body, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}
