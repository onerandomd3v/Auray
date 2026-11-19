import { deliveryQuotesRoute } from "../../../../../../server/fulfilment-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ orderReference: string }> }) { return deliveryQuotesRoute(request, context); }
export async function POST(request: Request, context: { params: Promise<{ orderReference: string }> }) { return deliveryQuotesRoute(request, context); }
