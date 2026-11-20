import { productMediaRoute } from "../../../../../../../server/catalogue-routes";

type Context = Readonly<{ params: Promise<Readonly<{ id: string }>> }>;
const productContext = (context: Context) => ({ params: context.params.then(({ id }) => ({ productId: id })) });
export async function GET(request: Request, context: Context): Promise<Response> { return productMediaRoute(request, productContext(context)); }
export async function POST(request: Request, context: Context): Promise<Response> { return productMediaRoute(request, productContext(context)); }
