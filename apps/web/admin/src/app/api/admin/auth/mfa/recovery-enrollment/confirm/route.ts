import { confirmRecoveryEnrollmentRoute } from "../../../../../../../server/admin-auth-routes";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return confirmRecoveryEnrollmentRoute(request); }
