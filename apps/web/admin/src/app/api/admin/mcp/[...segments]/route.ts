import { mcpManagementRoute } from "../../../../../server/mcp-routes";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> { return mcpManagementRoute(request); }
export async function POST(request: Request): Promise<Response> { return mcpManagementRoute(request); }
export async function PATCH(request: Request): Promise<Response> { return mcpManagementRoute(request); }
export async function DELETE(request: Request): Promise<Response> { return mcpManagementRoute(request); }
