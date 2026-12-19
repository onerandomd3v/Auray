import { handleCustomerOrderRequest } from "../../../../../server/customer-auth-bff";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ reference: string }> }): Promise<Response> {
  const { reference } = await context.params;
  return handleCustomerOrderRequest(request, "detail", reference);
}
