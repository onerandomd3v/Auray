import { analyticsRoute } from "../../../../../server/analytics-routes";

export function GET(request: Request): Promise<Response> {
  return analyticsRoute(request, "products");
}
