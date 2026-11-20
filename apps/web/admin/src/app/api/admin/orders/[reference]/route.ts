import { getOrderRoute } from "../../../../../server/order-routes";

export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ reference: string }> }) {
  const { reference } = await context.params;
  return getOrderRoute(request, reference);
}
