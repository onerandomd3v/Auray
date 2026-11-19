import { publishPolicyRoute } from "../../../../../server/policy-routes";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return publishPolicyRoute(request); }
