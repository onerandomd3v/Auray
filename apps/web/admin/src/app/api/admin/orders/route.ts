import { listOrdersRoute } from "../../../../server/order-routes";

export const dynamic = "force-dynamic";
export async function GET(request: Request) { return listOrdersRoute(request); }
