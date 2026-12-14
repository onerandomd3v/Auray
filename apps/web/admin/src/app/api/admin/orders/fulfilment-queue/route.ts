import { fulfilmentQueueRoute } from "../../../../../server/order-routes";

export async function GET(request: Request) { return fulfilmentQueueRoute(request); }
