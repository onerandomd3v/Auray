import { reconcileRefundRoute } from "../../../../../../server/refund-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ refundId: string }> };
export async function POST(request: Request, context: Context) { return reconcileRefundRoute(request, context); }
