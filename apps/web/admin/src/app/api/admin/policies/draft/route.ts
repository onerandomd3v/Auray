import { readPolicyRoute, savePolicyRoute } from "../../../../../server/policy-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return readPolicyRoute(request, "draft"); }
export async function PUT(request: Request) { return savePolicyRoute(request); }
