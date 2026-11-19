import { variantsRoute } from "../../../../../../../server/catalogue-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ productId: string }> };
export async function GET(request: Request, context: Context) { return variantsRoute(request, context); }
export async function POST(request: Request, context: Context) { return variantsRoute(request, context); }
