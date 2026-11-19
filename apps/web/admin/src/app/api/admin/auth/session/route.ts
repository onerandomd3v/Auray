import { sessionRoute } from "../../../../../server/admin-auth-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return sessionRoute(request); }
