import { listSubcategoriesRoute } from "../../../../../../../server/catalogue-routes";

type Context = Readonly<{ params: Promise<Readonly<Record<string, string>>> }>;

export async function GET(request: Request, context: Context) { return listSubcategoriesRoute(request, context); }
