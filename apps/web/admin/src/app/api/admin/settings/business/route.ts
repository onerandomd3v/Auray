import { businessSettingsRoute } from "../../../../../server/business-settings-routes";

export const dynamic = "force-dynamic";
export async function GET(request: Request): Promise<Response> {
  return businessSettingsRoute(request);
}

export async function PUT(request: Request): Promise<Response> {
  return businessSettingsRoute(request);
}
