import { versionPolicyRoute } from "../../../../../../server/policy-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ versionId: string }> };
export async function GET(request: Request, context: Context) { return versionPolicyRoute(request, context); }
