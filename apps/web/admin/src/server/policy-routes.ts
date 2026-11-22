import { adminError, adminJson, callAdminApi, isAdminApiResult, readJsonObject, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

type RouteContext = Readonly<{ params: Promise<Readonly<Record<string, string>>> }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function resultResponse(request: Request, result: Awaited<ReturnType<typeof callAdminApi>>, refreshSession = true): Promise<Response> {
  if (!isAdminApiResult(result)) return result;
  const response = adminJson(result.payload, result.status);
  return refreshSession ? refreshAdminSessionCookies(response, request, result.status) : response;
}

export async function readPolicyRoute(request: Request, section: "draft" | "preview", dependencies: AdminBffDependencies = {}): Promise<Response> {
  const path = section === "draft" ? "/v1/admin/policies/draft" : "/v1/admin/policies/draft/preview";
  return resultResponse(request, await callAdminApi(request, path, "GET", "session", undefined, dependencies));
}

export async function currentPolicyRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  return resultResponse(request, await callAdminApi(request, "/v1/admin/policies/current", "GET", "session", undefined, dependencies));
}

export async function savePolicyRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const body = await readJsonObject(request, 650_000);
  if (body instanceof Response) return body;
  if (Object.keys(body).some((key) => !["content", "expectedRevision"].includes(key)) || typeof body.content !== "string" || body.content.length < 1 || body.content.length > 100_000 ||
      !(body.expectedRevision === null || Number.isSafeInteger(body.expectedRevision) && Number(body.expectedRevision) >= 1))
    return adminError(400, "POLICY_DRAFT_INPUT_INVALID", "Review the policy text and try again.");
  return resultResponse(request, await callAdminApi(request, "/v1/admin/policies/draft", "PUT", "session", body, dependencies));
}

export async function publishPolicyRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const body = await readJsonObject(request, 2048);
  if (body instanceof Response) return body;
  if (Object.keys(body).length !== 3 || Object.keys(body).some((key) => !["expectedRevision", "expectedActiveVersionId", "confirm"].includes(key)) ||
      !Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 1 ||
      !(body.expectedActiveVersionId === null || typeof body.expectedActiveVersionId === "string" && uuid.test(body.expectedActiveVersionId)) || body.confirm !== true)
    return adminError(400, "POLICY_PUBLISH_INPUT_INVALID", "Review the publication details and try again.");
  return resultResponse(request, await callAdminApi(request, "/v1/admin/policies/publish", "POST", "session", body, dependencies));
}

export async function historyPolicyRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const input = new URL(request.url);
  const beforeVersion = input.searchParams.getAll("beforeVersion");
  if ([...input.searchParams.keys()].some((key) => key !== "beforeVersion") || beforeVersion.length > 1 || (beforeVersion.length === 1 && (!/^[1-9]\d{0,15}$/.test(beforeVersion[0]!) || !Number.isSafeInteger(Number(beforeVersion[0])))))
    return adminError(400, "POLICY_HISTORY_CURSOR_INVALID", "Review the version history request and try again.");
  const path = beforeVersion.length ? `/v1/admin/policies/history?beforeVersion=${beforeVersion[0]}` : "/v1/admin/policies/history";
  return resultResponse(request, await callAdminApi(request, path, "GET", "session", undefined, dependencies));
}

export async function versionPolicyRoute(request: Request, context: RouteContext, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const { versionId } = await context.params;
  if (!uuid.test(versionId ?? "")) return adminError(404, "POLICY_VERSION_NOT_FOUND", "The requested published version could not be found.");
  return resultResponse(request, await callAdminApi(request, `/v1/admin/policies/history/${versionId}`, "GET", "session", undefined, dependencies));
}
