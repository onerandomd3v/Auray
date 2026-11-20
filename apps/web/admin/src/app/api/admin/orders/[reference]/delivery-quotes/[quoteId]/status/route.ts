import { deliveryQuoteStatusRoute } from "../../../../../../../../server/fulfilment-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ reference: string; quoteId: string }> };
const routeContext = (context: Context) => ({ params: context.params.then(({ reference, quoteId }) => ({ orderReference: reference, quoteId })) });
export async function PUT(request: Request, context: Context) { return deliveryQuoteStatusRoute(request, routeContext(context)); }
