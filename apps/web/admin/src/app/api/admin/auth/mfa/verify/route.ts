import { verifyMfaRoute } from "../../../../../../server/admin-auth-routes";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return verifyMfaRoute(request); }
