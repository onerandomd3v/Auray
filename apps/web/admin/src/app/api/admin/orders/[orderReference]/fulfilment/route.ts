import { fulfilmentRoute } from "../../../../../../server/fulfilment-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ orderReference: string }> }) { return fulfilmentRoute(request, context); }
export async function PATCH(request: Request, context: { params: Promise<{ orderReference: string }> }) { return fulfilmentRoute(request, context); }
