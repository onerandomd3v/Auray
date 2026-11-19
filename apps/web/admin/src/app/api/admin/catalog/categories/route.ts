import { createCategoryRoute, listCategoriesRoute } from "../../../../../server/catalogue-routes";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return listCategoriesRoute(request); }
export async function POST(request: Request) { return createCategoryRoute(request); }
