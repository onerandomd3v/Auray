import { createRefundRoute } from "../../../../server/refund-routes";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return createRefundRoute(request); }
