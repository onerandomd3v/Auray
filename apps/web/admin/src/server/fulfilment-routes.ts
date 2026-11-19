import { adminError, adminJson, callAdminApi, isAdminApiResult, readJsonObject, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

type RouteContext = Readonly<{ params: Promise<Readonly<Record<string, string>>> }>;
const referencePattern = /^[A-Za-z0-9-]{1,40}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function relay(request: Request, path: string, method: "GET" | "POST" | "PATCH" | "PUT", body: unknown, deps: AdminBffDependencies) {
  const result = await callAdminApi(request, path, method, "session", body, deps);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}
async function reference(context: RouteContext): Promise<string | Response> {
  const { orderReference } = await context.params;
  return referencePattern.test(orderReference ?? "") ? orderReference! : adminError(404, "ORDER_NOT_FOUND");
}
export async function fulfilmentRoute(request: Request, context: RouteContext, deps: AdminBffDependencies = {}): Promise<Response> {
  const ref = await reference(context); if (ref instanceof Response) return ref;
  const suffix = new URL(request.url).pathname.endsWith("/history") ? "/history" : "";
  const path = `/v1/admin/orders/${ref}/fulfilment${suffix}`;
  if (request.method === "GET") return relay(request, path, "GET", undefined, deps);
  if (request.method !== "PATCH" || suffix) return adminError(405, "METHOD_NOT_ALLOWED");
  const body = await readJsonObject(request); if (body instanceof Response) return body;
  if (Object.keys(body).some(k => !["status", "expectedVersion"].includes(k)) || !["processing", "dispatched", "delivered", "returned"].includes(String(body.status)) || (body.expectedVersion !== undefined && (typeof body.expectedVersion !== "string" || body.expectedVersion.length > 40))) return adminError(400, "FULFILMENT_INPUT_INVALID");
  return relay(request, path, "PATCH", body, deps);
}
export async function deliveryQuotesRoute(request: Request, context: RouteContext, deps: AdminBffDependencies = {}): Promise<Response> {
  const ref = await reference(context); if (ref instanceof Response) return ref;
  const path = `/v1/admin/orders/${ref}/delivery-quotes`;
  if (request.method === "GET") return relay(request, path, "GET", undefined, deps);
  if (request.method !== "POST") return adminError(405, "METHOD_NOT_ALLOWED");
  const body = await readJsonObject(request); if (body instanceof Response) return body;
  if (Object.keys(body).some(k => !["amountKobo", "notes"].includes(k)) || !Number.isSafeInteger(body.amountKobo) || Number(body.amountKobo) <= 0 || (body.notes !== undefined && body.notes !== null && typeof body.notes !== "string")) return adminError(400, "DELIVERY_QUOTE_INPUT_INVALID");
  return relay(request, path, "POST", body, deps);
}
export async function deliveryQuoteStatusRoute(request: Request, context: RouteContext, deps: AdminBffDependencies = {}): Promise<Response> {
  const { orderReference, quoteId } = await context.params;
  if (!referencePattern.test(orderReference ?? "") || !uuid.test(quoteId ?? "")) return adminError(404, "DELIVERY_QUOTE_NOT_FOUND");
  if (request.method !== "PUT") return adminError(405, "METHOD_NOT_ALLOWED");
  const body = await readJsonObject(request); if (body instanceof Response) return body;
  if (Object.keys(body).length !== 1 || Object.keys(body)[0] !== "status" || !["accepted", "declined", "superseded"].includes(String(body.status))) return adminError(400, "DELIVERY_QUOTE_STATUS_INVALID");
  return relay(request, `/v1/admin/orders/${orderReference}/delivery-quotes/${quoteId}/status`, "PUT", body, deps);
}
export async function deliveryPaymentRoute(request: Request, context: RouteContext, deps: AdminBffDependencies = {}): Promise<Response> {
  const ref = await reference(context); if (ref instanceof Response) return ref;
  if (request.method !== "POST") return adminError(405, "METHOD_NOT_ALLOWED");
  const body = await readJsonObject(request); if (body instanceof Response) return body;
  if (Object.keys(body).some(k => !["quoteId", "status", "notes"].includes(k)) || !["unpaid", "paid", "waived", "refunded"].includes(String(body.status)) || (body.quoteId !== undefined && body.quoteId !== null && (typeof body.quoteId !== "string" || !uuid.test(body.quoteId))) || (body.notes !== undefined && body.notes !== null && typeof body.notes !== "string")) return adminError(400, "DELIVERY_PAYMENT_INPUT_INVALID");
  return relay(request, `/v1/admin/orders/${ref}/delivery-payment-events`, "POST", body, deps);
}
