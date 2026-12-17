"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "../components/button";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { Input, Select, Textarea } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { adminFetch } from "../client/admin-fetch";
import { actionConsequence, actionFields, type PendingAction } from "./mcp-action-summary";

type State = { deploymentEnabled: boolean; endpointConfigured: boolean; endpoint: string | null; issuer: string | null; ownerAccessEnabled: boolean; externalWritesEnabled: boolean; writeGateEnabled: boolean; writeDeploymentConfigured: boolean; supportedProtocolVersion: string; cimdEnabled: boolean; dcrEnabled: boolean };
type Integration = { id: string; clientId: string; name: string; applicationType: string; redirects: string[]; registeredAt: string; revoked: boolean; scopes: string[]; consentedAt: string | null; lastActivityAt: string | null };
type Activity = { action: string; outcome: string; occurredAt: string; clientName: string | null; details: Record<string, unknown> & { tool?: string; clientId?: string; requestId?: string } };
type ActionActivity = { action: string; outcome: string; occurredAt: string; clientName: string; details: { actionId: string; capability: string; target: string; risk: string; status: string } };
type ScopeOption = { id: string; label: string; description: string };
type DecisionResult = { data?: { id: string; status: string } };

const scopes: ScopeOption[] = [
  { id: "mcp:diagnostic", label: "MCP diagnostic", description: "Check that the authorized transport is responding. No business data." },
  { id: "analytics:read", label: "Business analytics", description: "Period metrics, trends, rankings and current operations." },
  { id: "analytics:customers:read", label: "Customer analytics", description: "Customer counts and cohorts, subject to the customer-read gate." },
  { id: "catalogue:read", label: "Catalogue read", description: "Products, categories, variants and stored image details." },
  { id: "catalogue:write", label: "Catalogue changes", description: "Enables allowlisted catalogue changes. Sensitive execution requires delegated authority or independent owner approval and current expected-state checks." },
  { id: "inventory:read", label: "Inventory read", description: "Variant stock and inventory alerts." },
  { id: "inventory:adjust", label: "Inventory adjustments", description: "Enables allowlisted stock adjustments and must be granted with inventory:read. Execution requires delegated authority or independent owner approval." },
  { id: "orders:read", label: "Orders read", description: "Search and read minimized order details and recent orders. Customer fields require the customer-read permission and feature gate." },
  { id: "fulfilment:read", label: "Fulfilment read", description: "Queues, order stages and history." },
  { id: "fulfilment:write", label: "Fulfilment changes", description: "Enables allowlisted fulfilment transitions. Execution requires delegated authority or independent owner approval and current order-state checks." },
  { id: "delivery:read", label: "Delivery read", description: "Delivery quotes and payment observations." },
  { id: "delivery:write", label: "Delivery changes", description: "Enables allowlisted delivery quotes and delivery-payment records. Execution requires delegated authority or independent owner approval. These do not alter product payment." },
  { id: "customers:read", label: "Customer records", description: "Customer profiles and order history, subject to the customer-read gate." },
  { id: "customers:financial:read", label: "Customer financial history", description: "Customer purchase amounts and spend aggregates." },
  { id: "actions:status", label: "Action status", description: "The integration's own action status only." },
  { id: "actions:delegate", label: "Conversational execution authority", description: "Lets this integration execute eligible sensitive proposals after its client confirmation flow without separate Admin verification per action. Auray cannot independently verify the client confirmation. Reduce this scope or revoke the integration to withdraw delegated authority." },
  { id: "customers:correct", label: "Customer association correction", description: "Enables allowlisted customer-association corrections after fresh owner approval and expected-association checks." },
  { id: "refunds:read", label: "Refund review", description: "Read bounded refund review records, safe status summaries and allowlisted history. Provider evidence is omitted." },
  { id: "refunds:initiate", label: "Refund initiation", description: "Blocked until high-impact owner verification, durable approval and provider intent safeguards are available." },
  { id: "settings:read", label: "Business settings read", description: "Customer-facing business contact settings." },
  { id: "settings:write", label: "Business settings changes", description: "Enables allowlisted public business-setting changes. Execution requires delegated authority or independent owner approval and a version check." },
];

async function jsonRequest(path: string, method = "GET", body?: unknown): Promise<unknown> {
  return adminFetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

function InputField({ id, label, value, onChange, type = "text", hint }: { id: string; label: string; value: string; onChange(value: string): void; type?: string; hint?: string }) {
  return <Input id={id} label={label} hint={hint} type={type} value={value} onChange={(event) => onChange(event.currentTarget.value)} />;
}

export function McpManagementPage() {
  const [state, setState] = useState<State | null>(null);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [actions, setActions] = useState<PendingAction[]>([]);
  const [actionActivity, setActionActivity] = useState<ActionActivity[]>([]);
  const [approvalPassword, setApprovalPassword] = useState("");
  const [approvalCode, setApprovalCode] = useState("");
  const [writePassword, setWritePassword] = useState("");
  const [writeCode, setWriteCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientName, setClientName] = useState("");
  const [applicationType, setApplicationType] = useState("native");
  const [redirectUris, setRedirectUris] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<Record<string, string[]>>({});
  const [copied, setCopied] = useState<"endpoint" | "config" | null>(null);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [status, registered, events, pending, actionEvents] = await Promise.all([
        jsonRequest("/api/admin/mcp/state"), jsonRequest("/api/admin/mcp/integrations"), jsonRequest("/api/admin/mcp/activity"), jsonRequest("/api/admin/mcp/actions"), jsonRequest("/api/admin/mcp/actions/activity"),
      ]) as [{ data?: State }, { data?: Integration[] }, { data?: Activity[] }, { data?: PendingAction[] }, { data?: ActionActivity[] }];
      setState(status.data ?? null); setIntegrations(registered.data ?? []); setActivity(events.data ?? []); setActions(pending.data ?? []); setActionActivity(actionEvents.data ?? []);
      setSelectedScopes(Object.fromEntries((registered.data ?? []).map((entry) => [entry.id, entry.scopes])));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The MCP settings could not be loaded."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function submit(path: string, method: string, body: unknown) {
    setSaving(true); setError("");
    try { await jsonRequest(path, method, body); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The MCP change could not be saved."); }
    finally { setSaving(false); }
  }

  async function decideAction(actionId: string, decision: "approved" | "rejected") {
    setSaving(true); setError("");
    try {
      const response = await jsonRequest(`/api/admin/mcp/actions/${actionId}/decision`, "POST", { decision, password: approvalPassword, code: approvalCode }) as DecisionResult;
      const authoritative = response.data;
      if (authoritative?.id === actionId) {
        setActions((current) => current.filter((action) => action.id !== actionId));
      }
      setApprovalPassword(""); setApprovalCode("");
      try { await load(); } catch { /* keep the authoritative terminal result reflected locally */ }
      if (authoritative?.status !== decision) setError(authoritative?.status === "expired" ? "The action expired before the decision was recorded." : `The action is already ${authoritative?.status ?? "terminal"}. The requested decision was not recorded.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The MCP action decision could not be saved."); }
    finally { setSaving(false); }
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submit("/api/admin/mcp/integrations", "POST", { clientId, name: clientName, applicationType, redirectUris: redirectUris.split(/\r?\n/).map((value) => value.trim()).filter(Boolean) });
    setClientId(""); setClientName(""); setRedirectUris("");
  }

  async function copyValue(kind: "endpoint" | "config", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setError("Clipboard access is unavailable. Select and copy the setup text manually.");
    }
  }

  const connectionExample = state?.endpoint && state.issuer ? JSON.stringify({
    endpoint: state.endpoint,
    authorization: {
      issuer: state.issuer,
      clientId: "<the HTTPS client ID registered below>",
      scopes: ["mcp:diagnostic"],
      flow: "authorization_code",
      codeChallengeMethod: "S256",
    },
  }, null, 2) : "Configure the public MCP endpoint and OAuth issuer to generate this example.";

  return <div className="grid gap-6">
    <PageHeader title="MCP" description="Manage scoped agent connections and explicitly delegated business actions." />
    {error && <Feedback title="MCP settings need attention">{error}</Feedback>}
    {loading && !state ? <LoadingState label="Loading MCP settings" /> : state ? <>
      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-access-title">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div><h2 id="mcp-access-title" className="m-0 text-title">Server access</h2><p className="mb-0 mt-1 text-small text-text-muted">Availability and owner access are separate controls.</p></div>
          <div className="flex flex-wrap gap-2"><Badge tone={state.deploymentEnabled ? "success" : "warning"}>{state.deploymentEnabled ? "Deployment enabled" : "Deployment disabled"}</Badge><Badge tone={state.ownerAccessEnabled ? "success" : "neutral"}>{state.ownerAccessEnabled ? "Owner access on" : "Owner access off"}</Badge><Badge tone={state.writeGateEnabled ? "warning" : "neutral"}>{state.writeGateEnabled ? "Owner write gate on" : "Owner write gate off"}</Badge><Badge tone={state.externalWritesEnabled ? "warning" : "neutral"}>{state.externalWritesEnabled ? "Write gates on" : "External writes disabled"}</Badge></div>
        </div>
        <dl className="grid gap-3 sm:grid-cols-2"><div><dt className="text-caption text-text-muted">MCP endpoint</dt><dd className="break-all font-mono text-small">{state.endpointConfigured ? state.endpoint : "Not configured"}</dd></div><div><dt className="text-caption text-text-muted">Authorization server</dt><dd className="break-all font-mono text-small">{state.endpointConfigured ? state.issuer : "Not configured"}</dd></div><div><dt className="text-caption text-text-muted">API management</dt><dd>Connected</dd></div><div><dt className="text-caption text-text-muted">External business writes</dt><dd>Controlled by deployment and owner gates</dd></div></dl>
        {!state.endpointConfigured && <p className="m-0 border border-warning-border bg-warning-bg p-3 text-small">Configure the public endpoint and OAuth signing keys in the API deployment before connecting an agent.</p>}
        <form className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => { event.preventDefault(); void submit("/api/admin/mcp/access", "PATCH", state.ownerAccessEnabled ? { enabled: false } : { enabled: true, password, code }); }}>
          {!state.ownerAccessEnabled && <><InputField id="mcp-password" label="Confirm owner password" type="password" value={password} onChange={setPassword} /><InputField id="mcp-code" label="Authenticator code" value={code} onChange={setCode} /></>}
          <div className="flex items-end"><Button type="submit" variant={state.ownerAccessEnabled ? "danger" : "primary"} disabled={saving || (!state.ownerAccessEnabled && (!state.endpointConfigured || !state.deploymentEnabled || !password || !/^\d{6}$/.test(code)))}>{state.ownerAccessEnabled ? "Disable access" : "Enable access"}</Button></div>
        </form>
        <div className="grid gap-3 border-t border-border pt-4">
          <div><h3 className="m-0 text-body">External business-write gate</h3><p className="mb-0 mt-1 text-small text-text-muted">This independent emergency gate defaults off. Enabling it also requires deployment configuration and a capability allowlist. Turning it off invalidates pending approvals.</p></div>
          <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(event) => { event.preventDefault(); void submit("/api/admin/mcp/writes", "PATCH", state.writeGateEnabled ? { enabled: false } : { enabled: true, password: writePassword, code: writeCode }).then(() => { setWritePassword(""); setWriteCode(""); }); }}>
            {!state.writeGateEnabled && <><InputField id="mcp-write-password" label="Confirm owner password" type="password" value={writePassword} onChange={setWritePassword} /><InputField id="mcp-write-code" label="Authenticator code" value={writeCode} onChange={setWriteCode} /></>}
            <div className="flex items-end"><Button type="submit" variant={state.writeGateEnabled ? "danger" : "secondary"} disabled={saving || (!state.writeGateEnabled && (!state.writeDeploymentConfigured || !writePassword || !/^\d{6}$/.test(writeCode)))}>{state.writeGateEnabled ? "Disable business writes" : "Enable business writes"}</Button></div>
          </form>
          {!state.writeDeploymentConfigured && <p className="m-0 text-caption text-text-muted">Deployment-level writes are disabled or no capability allowlist is configured. The owner gate cannot override that control.</p>}
        </div>
      </section>

      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-connect-title">
        <div><h2 id="mcp-connect-title" className="m-0 text-title">Connect an agent</h2><p className="mb-0 mt-1 text-small text-text-muted">Auray uses Streamable HTTP and OAuth authorization with S256 PKCE. The owner must approve each connection.</p></div>
        <ol className="m-0 grid gap-2 pl-5 text-small"><li>Register the client ID and exact redirect URI below. The client ID identifies the app; it is not a secret or proof of identity.</li><li>Use the endpoint and OAuth values below in a compatible MCP client. The client must support Streamable HTTP, OAuth authorization code, S256 PKCE and RFC 8707 resource indicators.</li><li>Connect to start authorization. Sign in to Admin, review the requested permissions and approve them with your password and authenticator code.</li><li>To reconnect, start authorization again. Revoke access here to block future requests immediately.</li></ol>
        <div className="grid gap-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="m-0 text-body">Connection values</h3><Button variant="secondary" disabled={!state.endpoint} onClick={() => { if (state.endpoint) void copyValue("endpoint", state.endpoint); }}>{copied === "endpoint" ? "Copied" : "Copy endpoint"}</Button></div>
          <pre className="m-0 overflow-x-auto border border-border bg-surface p-3 text-caption">{state.endpoint ?? "MCP endpoint not configured"}</pre>
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="m-0 text-body">Non-secret configuration example</h3><Button variant="secondary" disabled={!state.endpoint || !state.issuer} onClick={() => void copyValue("config", connectionExample)}>{copied === "config" ? "Copied" : "Copy example"}</Button></div>
          <pre className="m-0 overflow-x-auto border border-border bg-surface p-3 text-caption">{connectionExample}</pre>
          <p className="m-0 text-caption text-text-muted">This generic example shows values to enter in a compatible client; client configuration formats differ. It contains no access token or persistent secret. Request only the permissions the client needs. Scoped business reads and action status are available to authorized integrations. Write tools appear only when deployment and owner gates, capability allowlisting, and granted scopes permit them. Sensitive proposals use explicitly granted delegation or the alternate independently verified Admin approval flow. Refund initiation remains blocked.</p>
        </div>
        <p className="m-0 text-small">Client identity is owner-entered and is not verified by its name or logo. CIMD and dynamic registration are disabled; only the owner-managed client registration shown below is available. Test clients must use an HTTPS client ID with a non-root path. Native loopback redirects accept only literal 127.0.0.1 or [::1]; localhost is not allowed.</p>
        <p className="m-0 text-small">Troubleshooting: verify the endpoint and issuer are configured, the client ID and redirect URI match registration exactly, the client supports S256 PKCE and resource indicators, and owner access is enabled. Each tool requires its own active grant permission. <code>mcp:diagnostic</code> is required only for the transport diagnostic. Product images remain manual owner operations in Auray Admin.</p>
      </section>

      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-register-title">
        <div><h2 id="mcp-register-title" className="m-0 text-title">Register a client</h2><p className="mb-0 mt-1 text-small text-text-muted">Registration does not grant access; the owner still reviews and approves every authorization request.</p></div>
        <form className="grid gap-4 md:grid-cols-2" onSubmit={(event) => void register(event)}>
          <InputField id="client-id" label="Client ID" value={clientId} onChange={setClientId} hint="HTTPS URI with a non-root path. This is an identifier, not proof of identity." />
          <InputField id="client-name" label="Display name" value={clientName} onChange={setClientName} />
          <Select id="client-type" label="Application type" value={applicationType} onChange={(event) => setApplicationType(event.currentTarget.value)}><option value="native">Native app</option><option value="web">Web app</option></Select>
          <Textarea id="redirect-uris" label="Redirect URIs" value={redirectUris} onChange={(event) => setRedirectUris(event.currentTarget.value)} hint="One per line. Web redirects must use HTTPS. Native HTTP redirects must use literal loopback IPs." />
          <div className="md:col-span-2"><Button type="submit" disabled={saving || !clientId || !clientName || !redirectUris.trim()}>Register client</Button></div>
        </form>
      </section>

      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-integrations-title">
        <h2 id="mcp-integrations-title" className="m-0 text-title">Authorized integrations</h2>
        {integrations.length === 0 ? <p className="m-0 text-small text-text-muted">No client registrations yet.</p> : <div className="grid gap-4">{integrations.map((entry) => <article key={entry.id} className="grid gap-3 border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h3 className="m-0 text-body-lg">{entry.name}</h3><p className="mb-0 mt-1 break-all font-mono text-caption">{entry.clientId}</p></div><Badge tone={entry.revoked ? "warning" : entry.consentedAt ? "success" : "neutral"}>{entry.revoked ? "Revoked" : entry.consentedAt ? "Authorized" : "Registered"}</Badge></div>
          <p className="m-0 text-caption text-text-muted">{entry.applicationType} · Registered {new Date(entry.registeredAt).toLocaleString()} · Last activity {entry.lastActivityAt ? new Date(entry.lastActivityAt).toLocaleString() : "None"}</p>
          <p className="m-0 break-all text-caption">Redirects: {entry.redirects.join(", ")}</p>
          {!entry.revoked && entry.scopes.length > 0 && <fieldset className="grid gap-2 border-t border-border pt-3"><legend className="px-1 text-caption">Granted permissions (reductions only)</legend>{scopes.filter((scope) => entry.scopes.includes(scope.id)).map((scope) => <label key={scope.id} className="flex gap-2 text-small"><input type="checkbox" checked={selectedScopes[entry.id]?.includes(scope.id) ?? false} onChange={(event) => setSelectedScopes((current) => ({ ...current, [entry.id]: event.target.checked ? [...(current[entry.id] ?? []), scope.id] : (current[entry.id] ?? []).filter((value) => value !== scope.id) }))} /><span><strong>{scope.label}</strong> — {scope.description}</span></label>)}<Button className="justify-self-start" variant="secondary" disabled={saving || selectedScopes[entry.id]?.length === 0 || selectedScopes[entry.id]?.length === entry.scopes.length} onClick={() => void submit(`/api/admin/mcp/integrations/${entry.id}/scopes`, "PATCH", { scopes: selectedScopes[entry.id] })}>Save reduced permissions</Button></fieldset>}
          {!entry.revoked && <Button className="justify-self-start" variant="danger" disabled={saving} onClick={() => void submit(`/api/admin/mcp/integrations/${entry.id}`, "DELETE", {})}>Revoke integration</Button>}
        </article>)}</div>}
      </section>

      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-scopes-title">
        <h2 id="mcp-scopes-title" className="m-0 text-title">Permission reference</h2>
        <ul className="m-0 grid gap-2 pl-5 text-small">{scopes.map((scope) => <li key={scope.id}><strong>{scope.label}</strong> — {scope.description}</li>)}</ul>
        <p className="m-0 text-small">Read scopes and sensitive scopes are distinct. Permission changes are checked against the current grant on every request. Reducing a grant invalidates tokens that contain removed scopes. Enabling access does not enable writes.</p>
      </section>

      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-actions-title">
        <div><h2 id="mcp-actions-title" className="m-0 text-title">Pending MCP actions</h2><p className="mb-0 mt-1 text-small text-text-muted">Review the exact stored request, requesting integration, expected state, authority basis and consequences. This workspace remains an alternative for independent owner approval or rejection. Both decisions require fresh owner password and authenticator verification.</p></div>
        {actions.length === 0 ? <p className="m-0 text-small text-text-muted">No pending actions.</p> : actions.map((action) => <article key={action.id} className="grid gap-3 border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="m-0 text-body">{action.capability.replaceAll("_", " ")}</h3><p className="m-0 mt-1 text-small text-text-muted">{action.integrationName ?? "Integration"} · {action.risk} · expires {new Date(action.expiresAt).toLocaleString()}</p><a className="mt-2 inline-block text-small underline" href={`/mcp/approvals/${action.id}`}>Open action detail</a></div><Badge tone="warning">{action.status}</Badge></div>
          <p className="m-0 text-small">Execution authority: {action.authorizationBasis === "integration_delegated" ? "Owner-granted delegation. The client confirmation is not independently verified by Auray." : "Independent owner approval is required before execution."}</p><p className="m-0 text-small">Target: <code>{action.target}</code></p><p className="m-0 text-small"><strong>Consequence</strong> {actionConsequence(action)}</p><dl className="grid gap-2 border border-border bg-surface p-3 text-small sm:grid-cols-[minmax(10rem,auto)_1fr]">{actionFields(action).map(([label, value]) => <div key={label} className="contents"><dt className="font-medium capitalize">{label}</dt><dd className="m-0 break-words">{value}</dd></div>)}</dl>
          <div className="grid gap-3 sm:grid-cols-2"><InputField id={`mcp-action-password-${action.id}`} label="Confirm owner password" type="password" value={approvalPassword} onChange={setApprovalPassword} /><InputField id={`mcp-action-code-${action.id}`} label="Authenticator code" value={approvalCode} onChange={setApprovalCode} /></div>
          <div className="flex flex-wrap gap-2"><Button disabled={saving || !approvalPassword || !/^\d{6}$/.test(approvalCode)} onClick={() => void decideAction(action.id, "approved")}>Approve exact action</Button><Button variant="danger" disabled={saving || !approvalPassword || !/^\d{6}$/.test(approvalCode)} onClick={() => void decideAction(action.id, "rejected")}>Reject</Button></div>
        </article>)}
      </section>

      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-activity-title">
        <h2 id="mcp-activity-title" className="m-0 text-title">Integration activity</h2>
        {activity.length === 0 ? <p className="m-0 text-small text-text-muted">No integration activity recorded.</p> : <ul className="m-0 grid gap-2 p-0">{activity.map((entry, index) => <li key={`${entry.action}-${entry.occurredAt}-${index}`} className="flex flex-wrap justify-between gap-2 border-b border-border py-2 text-small"><span>{entry.action.startsWith("tool.") ? `${entry.outcome === "succeeded" ? "Attempted" : entry.outcome === "denied" ? "Denied" : "Failed"} ${entry.action.endsWith("write") ? "write" : "read"} · ${entry.details.tool ?? "tool"}` : entry.action.replaceAll(".", " ")} · {entry.clientName ?? "Auray"} · {entry.outcome}</span><time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time></li>)}</ul>}
        <p className="m-0 text-caption text-text-muted">Tool-call events include safe capability and outcome metadata. Arguments and results are excluded. Integration authorization is shown separately above.</p>
      </section>
      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-action-activity-title">
        <div><h2 id="mcp-action-activity-title" className="m-0 text-title">Action activity</h2><p className="mb-0 mt-1 text-caption text-text-muted">Bounded, redacted proposal and execution history remains available to the owner after integration revocation.</p></div>
        {actionActivity.length === 0 ? <p className="m-0 text-small text-text-muted">No MCP action activity recorded.</p> : <ul className="m-0 grid gap-2 p-0">{actionActivity.map((entry, index) => <li key={`${entry.details.actionId}-${entry.action}-${entry.occurredAt}-${index}`} className="grid gap-1 border-b border-border py-2 text-small sm:grid-cols-[1fr_auto]"><span><strong>{entry.action.replaceAll("_", " ")}</strong> · {entry.details.capability.replaceAll("_", " ")} · {entry.clientName} · {entry.outcome} · {entry.details.status}<br /><span className="text-caption text-text-muted">Target {entry.details.target} · {entry.details.risk} risk</span></span><time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time></li>)}</ul>}
      </section>
    </> : <Feedback title="MCP settings are unavailable">Reload the page or contact the Auray technical contact.</Feedback>}
  </div>;
}
