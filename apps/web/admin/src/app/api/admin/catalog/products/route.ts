import { createProductRoute, listProductsRoute } from "../../../../../server/catalogue-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return listProductsRoute(request); }
export async function POST(request: Request) { return createProductRoute(request); }
