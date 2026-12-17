import { adminError, adminJson, callAdminApi, isAdminApiResult, readJsonObject, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

function exactKeys(body: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(body);
  return required.every((key) => Object.hasOwn(body, key)) && keys.every((key) => required.includes(key) || optional.includes(key));
}

function apiPath(pathname: string, requestMethod: string): { path: string; method: "GET" | "POST" | "PATCH" | "DELETE"; maximumBytes?: number } | null {
  const suffix = pathname.startsWith("/api/admin/mcp/") ? pathname.slice("/api/admin/mcp".length) : "";
  if (suffix === "/state" || suffix === "/activity" || suffix === "/integrations" && requestMethod === "GET") return { path: `/v1/admin/mcp${suffix}`, method: "GET" };
  if (suffix === "/actions" && requestMethod === "GET") return { path: "/v1/admin/mcp/actions", method: "GET" };
  if (suffix === "/actions/activity" && requestMethod === "GET") return { path: "/v1/admin/mcp/actions/activity", method: "GET" };
  const actionDecision = /^\/actions\/([0-9a-f-]{36})\/decision$/i.exec(suffix);
  if (actionDecision && requestMethod === "POST") return { path: `/v1/admin/mcp/actions/${actionDecision[1]}/decision`, method: "POST", maximumBytes: 4096 };
  const action = /^\/actions\/([0-9a-f-]{36})$/i.exec(suffix);
  if (action && requestMethod === "GET") return { path: `/v1/admin/mcp/actions/${action[1]}`, method: "GET" };
  if (suffix === "/integrations" && requestMethod === "POST") return { path: "/v1/admin/mcp/integrations", method: "POST", maximumBytes: 16_384 };
  if (suffix === "/access") return { path: "/v1/admin/mcp/access", method: "PATCH", maximumBytes: 4096 };
  if (suffix === "/writes") return { path: "/v1/admin/mcp/writes", method: "PATCH", maximumBytes: 4096 };
  const interaction = /^\/interactions\/([A-Za-z0-9_-]{12,128})$/.exec(suffix);
  if (interaction) return { path: `/v1/admin/mcp/interactions/${interaction[1]}`, method: requestMethod === "POST" ? "POST" : "GET", maximumBytes: 8192 };
  const integration = /^\/integrations\/([0-9a-f-]{36})$/i.exec(suffix);
  if (integration) return { path: `/v1/admin/mcp/integrations/${integration[1]}`, method: "DELETE" };
  const scopes = /^\/integrations\/([0-9a-f-]{36})\/scopes$/i.exec(suffix);
  if (scopes) return { path: `/v1/admin/mcp/integrations/${scopes[1]}/scopes`, method: "PATCH", maximumBytes: 4096 };
  return null;
}

export async function mcpManagementRoute(request: Request, dependencies: AdminBffDependencies = {}): Promise<Response> {
  const route = apiPath(new URL(request.url).pathname, request.method);
  if (!route) return adminError(404, "MCP_ROUTE_UNAVAILABLE");
  if (request.method !== route.method) return adminError(405, "METHOD_NOT_ALLOWED");
  let body: Record<string, unknown> | undefined;
  if (route.method !== "GET" && route.method !== "DELETE") {
    const parsed = await readJsonObject(request, route.maximumBytes);
    if (parsed instanceof Response) return parsed;
    body = parsed;
    if (route.path.endsWith("/integrations")) {
      if (!exactKeys(body, ["clientId", "name", "applicationType", "redirectUris"]) || typeof body.clientId !== "string" || typeof body.name !== "string" || !["web", "native"].includes(String(body.applicationType)) || !Array.isArray(body.redirectUris) || body.redirectUris.some((value) => typeof value !== "string")) return adminError(400, "MCP_CLIENT_INPUT_INVALID");
    } else if (route.path.endsWith("/access")) {
      if (!exactKeys(body, ["enabled"], ["password", "code"]) || typeof body.enabled !== "boolean" || (body.enabled && (typeof body.password !== "string" || typeof body.code !== "string")) || (!body.enabled && (Object.hasOwn(body, "password") || Object.hasOwn(body, "code")))) return adminError(400, "MCP_ACCESS_INPUT_INVALID");
    } else if (route.path.endsWith("/writes")) {
      if (!exactKeys(body, ["enabled"], ["password", "code"]) || typeof body.enabled !== "boolean" || (body.enabled && (typeof body.password !== "string" || typeof body.code !== "string")) || (!body.enabled && (Object.hasOwn(body, "password") || Object.hasOwn(body, "code")))) return adminError(400, "MCP_WRITE_GATE_INPUT_INVALID");
    } else if (route.path.includes("/interactions/")) {
      if (!exactKeys(body, ["approve"], ["scopes", "password", "code"]) || typeof body.approve !== "boolean" || (body.approve && (!Array.isArray(body.scopes) || typeof body.password !== "string" || typeof body.code !== "string"))) return adminError(400, "MCP_CONSENT_INPUT_INVALID");
    } else if (route.path.endsWith("/scopes")) {
      if (!exactKeys(body, ["scopes"]) || !Array.isArray(body.scopes) || body.scopes.some((scope) => typeof scope !== "string")) return adminError(400, "MCP_SCOPE_INPUT_INVALID");
    } else if (route.path.endsWith("/decision")) {
      if (!exactKeys(body, ["decision", "password", "code"]) || !["approved", "rejected"].includes(String(body.decision)) || typeof body.password !== "string" || typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) return adminError(400, "MCP_ACTION_DECISION_INVALID");
    } else return adminError(404, "MCP_ROUTE_UNAVAILABLE");
  }
  const result = await callAdminApi(request, route.path, route.method, "session", body, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}
