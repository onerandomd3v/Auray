import { analyticsRoute } from "../../../../../server/analytics-routes";

export const dynamic = "force-dynamic";
export function GET(request: Request): Promise<Response> {
  return analyticsRoute(request, "products");
}
