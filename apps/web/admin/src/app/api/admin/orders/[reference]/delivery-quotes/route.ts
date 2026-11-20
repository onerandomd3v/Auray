import { deliveryQuotesRoute } from "../../../../../../server/fulfilment-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ reference: string }> };
const routeContext = (context: Context) => ({ params: context.params.then(({ reference }) => ({ orderReference: reference })) });
export async function GET(request: Request, context: Context) { return deliveryQuotesRoute(request, routeContext(context)); }
export async function POST(request: Request, context: Context) { return deliveryQuotesRoute(request, routeContext(context)); }
