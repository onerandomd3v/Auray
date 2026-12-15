import { adminError, adminJson, callAdminApi, isAdminApiResult, isTodayOrEarlierInLagos, refreshAdminSessionCookies, type AdminBffDependencies } from "./admin-bff";

const presets = new Set(["today", "this_week", "this_month", "last_7_days", "last_30_days"]);

export async function analyticsRoute(request: Request, section: "overview" | "trends" | "products" | "inventory" | "recent-orders", dependencies: AdminBffDependencies = {}): Promise<Response> {
  if (request.method !== "GET") return adminError(405, "METHOD_NOT_ALLOWED");
  const params = new URL(request.url).searchParams;
  const allowed = section === "overview" ? ["period", "from", "to"] : section === "trends" ? ["period", "from", "to", "grain"] : section === "products" ? ["period", "from", "to", "sort", "limit"] : ["limit"];
  if ([...params.keys()].some((key) => !allowed.includes(key) || params.getAll(key).length !== 1)) return invalid();
  if (section === "overview" || section === "trends" || section === "products") {
    const hasPeriod = params.has("period"); const hasFrom = params.has("from"); const hasTo = params.has("to");
    if (hasPeriod && (hasFrom || hasTo) || hasFrom !== hasTo || hasPeriod && !presets.has(params.get("period") ?? "")) return invalid();
    if (hasFrom && (!validDate(params.get("from")) || !validDate(params.get("to")) || dateCount(params.get("from")!, params.get("to")!) > 366 || dateCount(params.get("from")!, params.get("to")!) < 1 || !isTodayOrEarlierInLagos(params.get("to")!))) return invalid();
    if (section === "products" && params.has("sort") && !["revenue", "units"].includes(params.get("sort") ?? "")) return invalid();
    if (section === "products" && params.has("limit") && (!/^[1-9]\d?$/.test(params.get("limit") ?? "") || Number(params.get("limit")) > 10)) return invalid();
    if (section === "trends" && params.has("grain")) {
      const grain = params.get("grain");
      if (grain !== "day" && grain !== "week" && grain !== "month") return invalid();
      if (hasFrom) {
        const days = dateCount(params.get("from")!, params.get("to")!);
        if (grain === "day" && days > 62 || grain === "week" && days > 180) return invalid();
      }
    }
  } else if (params.has("limit") && (!/^[1-9]\d?$/.test(params.get("limit") ?? "") || Number(params.get("limit")) > 10)) return invalid();

  const query = new URLSearchParams();
  for (const key of allowed) { const value = params.get(key); if (value !== null) query.set(key, value); }
  const path = `/v1/admin/analytics/${section}${query.size ? `?${query.toString()}` : ""}`;
  const result = await callAdminApi(request, path, "GET", "session", undefined, dependencies);
  if (!isAdminApiResult(result)) return result;
  return refreshAdminSessionCookies(adminJson(result.payload, result.status), request, result.status);
}

function validDate(value: string | null): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function dateCount(from: string, to: string): number { return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1; }
function invalid(): Response { return adminError(422, "VALIDATION_FAILED", "The analytics query is invalid."); }
