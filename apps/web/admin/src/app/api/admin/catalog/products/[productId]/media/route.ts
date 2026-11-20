import { productMediaRoute } from "../../../../../../../server/catalogue-routes";

type Context = Readonly<{ params: Promise<Readonly<{ productId: string }>> }>;
export async function GET(request: Request, context: Context): Promise<Response> { return productMediaRoute(request, context); }
export async function POST(request: Request, context: Context): Promise<Response> { return productMediaRoute(request, context); }
