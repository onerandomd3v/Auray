import { adminError, adminJson, callAdminApi, isAdminApiResult, readJsonObject, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

const settingsPath = "/v1/admin/settings/business";
const settingsKeys = ["expectedVersion", "businessName", "supportEmail", "supportPhone", "whatsappUrl", "businessAddress", "lowStockThreshold"] as const;

export async function businessSettingsRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method === "GET") {
    const result = await callAdminApi(request, settingsPath, "GET", "session", undefined, dependencies);
    if (!isAdminApiResult(result)) return result;
    return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
  }
  if (request.method !== "PUT") return adminError(405, "METHOD_NOT_ALLOWED");
  const body = await readJsonObject(request, 8192);
  if (body instanceof Response) return body;
  if (Object.keys(body).length !== settingsKeys.length || Object.keys(body).some((key) => !settingsKeys.includes(key as typeof settingsKeys[number])) ||
      !(body.expectedVersion === null || Number.isSafeInteger(body.expectedVersion) && Number(body.expectedVersion) >= 1) ||
      typeof body.businessName !== "string" ||
      !(body.supportEmail === null || typeof body.supportEmail === "string") ||
      !(body.supportPhone === null || typeof body.supportPhone === "string") ||
      !(body.whatsappUrl === null || typeof body.whatsappUrl === "string") ||
      !(body.businessAddress === null || typeof body.businessAddress === "string") ||
      !Number.isInteger(body.lowStockThreshold) || Number(body.lowStockThreshold) < 0 || Number(body.lowStockThreshold) > 100000)
    return adminError(400, "BUSINESS_SETTINGS_INPUT_INVALID", "Review the store information and try again.");
  const result = await callAdminApi(request, settingsPath, "PUT", "session", body, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}
