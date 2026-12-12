import { deleteCategoryRoute, updateCategoryRoute } from "../../../../../../server/catalogue-routes";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function PUT(request: Request, context: Context) { return updateCategoryRoute(request, context); }
export async function DELETE(request: Request, context: Context) { return deleteCategoryRoute(request, context); }
