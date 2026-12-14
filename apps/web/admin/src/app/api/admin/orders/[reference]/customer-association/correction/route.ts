import { correctCustomerAssociationRoute } from "../../../../../../../server/customer-routes";

export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ reference: string }> }) {
  const { reference } = await context.params;
  return correctCustomerAssociationRoute(request, reference);
}
