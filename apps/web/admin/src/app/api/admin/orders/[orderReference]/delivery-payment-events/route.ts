import { deliveryPaymentRoute } from "../../../../../../server/fulfilment-routes";
export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ orderReference: string }> }) { return deliveryPaymentRoute(request, context); }
