import { adminError, adminJson, callAdminApi, isAdminApiResult, readJsonObject, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

type RouteContext = Readonly<{ params: Promise<Readonly<Record<string, string>>> }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const idempotencyKey = /^[A-Za-z0-9_-]{16,160}$/;

async function returnApi(request: Request, result: Awaited<ReturnType<typeof callAdminApi>>): Promise<Response> {
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

export async function createRefundRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const body = await readJsonObject(request, 4096);
  if (body instanceof Response) return body;
  if (Object.keys(body).some((key) => !["paymentAttemptId", "amountKobo", "idempotencyKey", "confirmed", "reason", "retryOfRefundId"].includes(key)) ||
      !uuid.test(String(body.paymentAttemptId)) || typeof body.amountKobo !== "string" || !/^[1-9][0-9]{0,14}$/.test(body.amountKobo) ||
      typeof body.idempotencyKey !== "string" || !idempotencyKey.test(body.idempotencyKey) || body.confirmed !== true ||
      (body.retryOfRefundId !== undefined && (typeof body.retryOfRefundId !== "string" || !uuid.test(body.retryOfRefundId))) ||
      (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length < 1 || body.reason.length > 500)))
    return adminError(400, "REFUND_REQUEST_INVALID", "Review the refund details and confirm the exact amount.");
  return returnApi(request, await callAdminApi(request, "/v1/admin/refunds", "POST", "session", body, dependencies));
}

export async function reviewRefundsRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const input = new URL(request.url);
  const cursors = input.searchParams.getAll("cursor");
  if ([...input.searchParams.keys()].some((key) => key !== "cursor") || cursors.length > 1 ||
      (cursors.length === 1 && (cursors[0]!.length > 80 || !/^[A-Za-z0-9_-]+$/.test(cursors[0]!))))
    return adminError(400, "REFUND_REVIEW_CURSOR_INVALID", "Refresh the refund review list and try again.");
  const suffix = cursors.length ? `?cursor=${cursors[0]}` : "";
  return returnApi(request, await callAdminApi(request, `/v1/admin/refunds/review${suffix}`, "GET", "session", undefined, dependencies));
}

export async function refundAuditRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { paymentAttemptId } = await context.params;
  if (!uuid.test(paymentAttemptId ?? "")) return adminError(404, "REFUND_AUDIT_PAYMENT_NOT_FOUND", "The requested payment audit history was not found.");
  const input = new URL(request.url);
  const cursors = input.searchParams.getAll("cursor");
  if ([...input.searchParams.keys()].some((key) => key !== "cursor") || cursors.length > 1 ||
      (cursors.length === 1 && (cursors[0]!.length > 80 || !/^[A-Za-z0-9_-]+$/.test(cursors[0]!))))
    return adminError(400, "REFUND_AUDIT_CURSOR_INVALID", "Refresh the payment audit history and try again.");
  const suffix = cursors.length ? `?cursor=${cursors[0]}` : "";
  return returnApi(request, await callAdminApi(request, `/v1/admin/refunds/review/${paymentAttemptId}/history${suffix}`, "GET", "session", undefined, dependencies));
}

export async function refundByIdRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { refundId } = await context.params;
  if (!uuid.test(refundId ?? "")) return adminError(404, "REFUND_NOT_FOUND", "The requested refund could not be found.");
  return returnApi(request, await callAdminApi(request, `/v1/admin/refunds/${refundId}`, "GET", "session", undefined, dependencies));
}

export async function reconcileRefundRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { refundId } = await context.params;
  if (!uuid.test(refundId ?? "")) return adminError(404, "REFUND_NOT_FOUND", "The requested refund could not be found.");
  const body = await readJsonObject(request, 1024);
  if (body instanceof Response) return body;
  if (Object.keys(body).length !== 0) return adminError(400, "REFUND_RECONCILE_INPUT_INVALID");
  return returnApi(request, await callAdminApi(request, `/v1/admin/refunds/${refundId}/reconcile`, "POST", "session", body, dependencies));
}
