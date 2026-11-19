import { refundByIdRoute } from "../../../../../server/refund-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ refundId: string }> };
export async function GET(request: Request, context: Context) { return refundByIdRoute(request, context); }
