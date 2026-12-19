import { handleCustomerOrderRequest } from "../../../../../server/customer-auth-bff";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: Request, context: { params: Promise<{ orderReference: string }> }): Promise<Response> {
  const { orderReference } = await context.params;
  return handleCustomerOrderRequest(request, "claim", orderReference);
}
