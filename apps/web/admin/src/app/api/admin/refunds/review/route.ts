import { reviewRefundsRoute } from "../../../../../server/refund-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return reviewRefundsRoute(request); }
