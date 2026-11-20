import { productMediaByIdRoute } from "../../../../../../server/catalogue-routes";

type Context = Readonly<{ params: Promise<Readonly<{ id: string }>> }>;
export async function PUT(request: Request, context: Context): Promise<Response> { return productMediaByIdRoute(request, context); }
export async function DELETE(request: Request, context: Context): Promise<Response> { return productMediaByIdRoute(request, context); }
