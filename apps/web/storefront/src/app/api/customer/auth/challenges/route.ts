import { handleCustomerAuth } from "../../../../../server/customer-auth-bff";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: Request): Promise<Response> { return handleCustomerAuth(request, "challenge"); }
