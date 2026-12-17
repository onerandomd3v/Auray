import { AdminShell } from "../../../../../components/admin-shell";
import { McpActionDetailPage } from "../../../../../mcp/mcp-action-detail-page";

export default async function Page({ params }: { params: Promise<{ actionId: string }> }) {
  const { actionId } = await params;
  return <AdminShell><McpActionDetailPage actionId={actionId} /></AdminShell>;
}
