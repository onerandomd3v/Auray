import { historyPolicyRoute } from "../../../../../server/policy-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return historyPolicyRoute(request); }
