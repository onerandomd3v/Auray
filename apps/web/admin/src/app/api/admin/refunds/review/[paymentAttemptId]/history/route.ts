import { refundAuditRoute } from "../../../../../../../server/refund-routes";

export const dynamic = "force-dynamic";
type RouteContext = Readonly<{ params: Promise<Readonly<{ paymentAttemptId: string }>> }>;
export async function GET(request: Request, context: RouteContext) { return refundAuditRoute(request, context); }
