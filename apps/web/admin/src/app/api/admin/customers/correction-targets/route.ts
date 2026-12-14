import { listCustomerCorrectionTargetsRoute } from "../../../../../server/customer-routes";

export const dynamic = "force-dynamic";
export async function GET(request: Request) { return listCustomerCorrectionTargetsRoute(request); }
