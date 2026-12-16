import { McpManagementPage } from "../../../mcp/mcp-management-page";
import { AdminShell } from "../../../components/admin-shell";

export default function Page() {
  return <AdminShell><McpManagementPage /></AdminShell>;
}
