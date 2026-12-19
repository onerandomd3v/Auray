import { handleCustomerAuth } from "../../../../../server/customer-auth-bff";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request): Promise<Response> { return handleCustomerAuth(request, "session"); }
export async function DELETE(request: Request): Promise<Response> { return handleCustomerAuth(request, "logout"); }
