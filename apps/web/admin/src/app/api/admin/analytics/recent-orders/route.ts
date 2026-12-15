import { analyticsRoute } from "../../../../../server/analytics-routes";

export const dynamic = "force-dynamic";
export async function GET(request: Request) { return analyticsRoute(request, "recent-orders"); }
