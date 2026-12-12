import { productByIdRoute } from "../../../../../../server/catalogue-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) { return productByIdRoute(request, context); }
export async function PUT(request: Request, context: Context) { return productByIdRoute(request, context); }
export async function PATCH(request: Request, context: Context) { return productByIdRoute(request, context); }
export async function DELETE(request: Request, context: Context) { return productByIdRoute(request, context); }
