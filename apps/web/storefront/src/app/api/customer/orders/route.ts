import { handleCustomerOrderRequest } from "../../../../server/customer-auth-bff";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request): Promise<Response> { return handleCustomerOrderRequest(request, "list"); }
