import { variantsRoute } from "../../../../../../../server/catalogue-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const productContext = (context: Context) => ({ params: context.params.then(({ id }) => ({ productId: id })) });
export async function GET(request: Request, context: Context) { return variantsRoute(request, productContext(context)); }
export async function POST(request: Request, context: Context) { return variantsRoute(request, productContext(context)); }
