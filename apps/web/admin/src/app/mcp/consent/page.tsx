import { redirect } from "next/navigation";
import { McpConsentPage } from "../../../mcp/mcp-consent-page";
import { AdminShell } from "../../../components/admin-shell";
import { getAdminSession } from "../../../server/admin-session";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ interaction?: string | string[] }> }) {
  const params = await searchParams;
  const interaction = Array.isArray(params.interaction) ? params.interaction[0] : params.interaction;
  if (!interaction || !/^[A-Za-z0-9_-]{12,128}$/.test(interaction)) {
    return <main className="p-6"><p role="alert">This connection request is invalid or has expired.</p></main>;
  }
  if (!await getAdminSession()) {
    const returnTo = `/mcp/consent?interaction=${encodeURIComponent(interaction)}`;
    redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
  }
  return <AdminShell><main className="mx-auto max-w-4xl p-6"><McpConsentPage interactionId={interaction} /></main></AdminShell>;
}
