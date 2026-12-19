import { handleCustomerOrderRequest } from "../../../../../server/customer-auth-bff";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: Request, context: { params: Promise<{ reference: string }> }): Promise<Response> {
  const { reference } = await context.params;
  return handleCustomerOrderRequest(request, "claim", reference);
}
