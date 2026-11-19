import { deliveryQuoteStatusRoute } from "../../../../../../../../server/fulfilment-routes";
export const dynamic = "force-dynamic";
export async function PUT(request: Request, context: { params: Promise<{ orderReference: string; quoteId: string }> }) { return deliveryQuoteStatusRoute(request, context); }
