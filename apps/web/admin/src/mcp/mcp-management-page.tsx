"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../components/button";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { Dialog } from "../components/dialog";
import { Input, Select, Textarea } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { adminFetch, apiData } from "../client/admin-fetch";
import { actionConsequence, actionFields, type PendingAction } from "./mcp-action-summary";

type State = { deploymentEnabled: boolean; endpointConfigured: boolean; endpoint: string | null; issuer: string | null; ownerAccessEnabled: boolean; externalWritesEnabled: boolean; writeGateEnabled: boolean; writeDeploymentConfigured: boolean; supportedProtocolVersion: string; cimdEnabled: boolean; dcrEnabled: boolean };
type Integration = { id: string; clientId: string; name: string; applicationType: string; redirects: string[]; registeredAt: string; revoked: boolean; scopes: string[]; consentedAt: string | null; lastActivityAt: string | null };
type Activity = { action: string; outcome: string; occurredAt: string; clientName: string | null; details: Record<string, unknown> & { tool?: string; clientId?: string; requestId?: string } };
type ActionActivity = { action: string; outcome: string; occurredAt: string; clientName: string; details: { actionId: string; capability: string; target: string; risk: string; status: string } };
type ScopeOption = { id: string; label: string; description: string };
type SubmitResult = { requestSucceeded: boolean; stateConfirmed: boolean; error?: string };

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
  const [actionsError, setActionsError] = useState("");
  const [activityError, setActivityError] = useState("");
  const [actionsLoading, setActionsLoading] = useState(true);
  const [actionNotice, setActionNotice] = useState("");
  const [writePassword, setWritePassword] = useState("");
  const [writeCode, setWriteCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [mutationNeedsRefresh, setMutationNeedsRefresh] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientName, setClientName] = useState("");
  const [applicationType, setApplicationType] = useState("native");
  const [redirectUris, setRedirectUris] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<Record<string, string[]>>({});
  const [copied, setCopied] = useState<"endpoint" | "config" | null>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [gateDialog, setGateDialog] = useState<"access-on" | "access-off" | "writes-on" | "writes-off" | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<Integration | null>(null);
  const [rejectTarget, setRejectTarget] = useState<PendingAction | null>(null);
  const [rejectPassword, setRejectPassword] = useState("");
  const [rejectCode, setRejectCode] = useState("");
  const [rejectError, setRejectError] = useState("");
  const [rejectSaving, setRejectSaving] = useState(false);
  const refreshVersion = useRef(0);
  const mutationInFlight = useRef(false);
  const refreshHistory = useCallback((version: number) => {
    setActionsLoading(true);
    setActionsError("");
    setActivityError("");
    void jsonRequest("/api/admin/mcp/actions").then((response) => {
      if (version === refreshVersion.current) setActions(apiData<PendingAction[]>(response) ?? []);
    }).catch(() => {
      if (version === refreshVersion.current) setActionsError("Pending approvals could not be loaded.");
    }).finally(() => {
      if (version === refreshVersion.current) setActionsLoading(false);
    });
    void jsonRequest("/api/admin/mcp/activity").then((response) => {
      if (version === refreshVersion.current) setActivity(apiData<Activity[]>(response) ?? []);
    }).catch(() => {
      if (version === refreshVersion.current) setActivityError((current) => current ? `${current} Recent application activity could not be loaded.` : "Recent application activity could not be loaded.");
    });
    void jsonRequest("/api/admin/mcp/actions/activity").then((response) => {
      if (version === refreshVersion.current) setActionActivity(apiData<ActionActivity[]>(response) ?? []);
    }).catch(() => {
      if (version === refreshVersion.current) setActivityError((current) => current ? `${current} Approval history could not be loaded.` : "Approval history could not be loaded.");
    });
  }, []);
  const load = useCallback(async (): Promise<boolean> => {
    const version = ++refreshVersion.current;
    setLoading(true);
    refreshHistory(version);
    const [statusResult, integrationsResult] = await Promise.allSettled([
      jsonRequest("/api/admin/mcp/state"), jsonRequest("/api/admin/mcp/integrations"),
    ]);
    if (version !== refreshVersion.current) return false;
    const status = statusResult.status === "fulfilled" ? apiData<State>(statusResult.value) : null;
    const registered = integrationsResult.status === "fulfilled" ? apiData<Integration[]>(integrationsResult.value) : null;
    if (status) setState(status);
    if (registered) {
      setIntegrations(registered);
      setSelectedScopes(Object.fromEntries(registered.map((entry) => [entry.id, entry.scopes])));
    }
    const criticalReadFailed = statusResult.status === "rejected" || integrationsResult.status === "rejected";
    if (criticalReadFailed) setError(statusResult.status === "rejected"
      ? (statusResult.reason instanceof Error ? statusResult.reason.message : "MCP state could not be loaded.")
      : (integrationsResult.status === "rejected" && integrationsResult.reason instanceof Error ? integrationsResult.reason.message : "Connected applications could not be loaded."));
    else { setMutationNeedsRefresh(false); setError(""); }
    setLoading(false);
    return !criticalReadFailed;
  }, [refreshHistory]);
  useEffect(() => { void load(); }, [load]);

  async function submit(path: string, method: string, body: unknown, protective = false): Promise<SubmitResult> {
    if (mutationNeedsRefresh && !protective) {
      const message = "Refresh MCP settings before submitting another change.";
      setError(message);
      return { requestSucceeded: false, stateConfirmed: false, error: message };
    }
    if (mutationInFlight.current) return { requestSucceeded: false, stateConfirmed: false, error: "Another MCP change is still being saved." };
    mutationInFlight.current = true;
    const requestVersion = ++refreshVersion.current;
    setSaving(true); setError("");
    try {
      try { await jsonRequest(path, method, body); }
      catch (cause) {
        const message = cause instanceof Error ? cause.message : "The MCP change could not be saved.";
        if (requestVersion === refreshVersion.current) { setLoading(false); refreshHistory(requestVersion); }
        setError(message);
        return { requestSucceeded: false, stateConfirmed: false, error: message };
      }
      const version = ++refreshVersion.current;
      refreshHistory(version);
      let stateConfirmed = false;
      try {
        const requestBody = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
        if (path === "/api/admin/mcp/access" || path === "/api/admin/mcp/writes") {
          const response = await jsonRequest("/api/admin/mcp/state");
          const current = apiData<State>(response);
          if (version === refreshVersion.current) setState(current);
          const enabledField = path.endsWith("/access") ? current.ownerAccessEnabled : current.writeGateEnabled;
          stateConfirmed = version === refreshVersion.current && enabledField === requestBody.enabled;
        } else {
          const response = await jsonRequest("/api/admin/mcp/integrations");
          const registered = apiData<Integration[]>(response) ?? [];
          if (version === refreshVersion.current) {
            setIntegrations(registered);
            setSelectedScopes(Object.fromEntries(registered.map((entry) => [entry.id, entry.scopes])));
          }
          const pathParts = path.split("/");
          const targetId = pathParts[5];
          const target = registered.find((entry) => entry.id === targetId);
          const isDelete = method === "DELETE";
          const isScopesUpdate = path.endsWith("/scopes");
          const registrationConfirmed = method === "POST" && typeof requestBody.clientId === "string" && registered.some((entry) => entry.clientId === requestBody.clientId && !entry.revoked);
          const disconnectConfirmed = isDelete && (!target || target.revoked);
          const scopes = requestBody.scopes;
          const scopesConfirmed = Boolean(isScopesUpdate && target && Array.isArray(scopes) && target.scopes.length === scopes.length && target.scopes.every((scope) => scopes.includes(scope)));
          stateConfirmed = version === refreshVersion.current && (registrationConfirmed || disconnectConfirmed || scopesConfirmed);
        }
      } catch {
        stateConfirmed = false;
      }
      if (version === refreshVersion.current) setLoading(false);
      if (!stateConfirmed) {
        setMutationNeedsRefresh(true);
        setError("The MCP request was accepted, but the affected settings could not be confirmed. Refresh settings before making another change.");
        return { requestSucceeded: true, stateConfirmed: false };
      }
      return { requestSucceeded: true, stateConfirmed: true };
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }

  async function rejectLoadedAction() {
    if (!rejectTarget) return;
    setRejectSaving(true); setRejectError("");
    try {
      const response = await jsonRequest(`/api/admin/mcp/actions/${encodeURIComponent(rejectTarget.id)}/decision`, "POST", { decision: "rejected", password: rejectPassword, code: rejectCode });
      const authoritative = apiData<PendingAction>(response);
      const version = ++refreshVersion.current;
      setLoading(false);
      if (authoritative.status !== "pending") setActions((current) => current.filter((entry) => entry.id !== rejectTarget.id));
      else setActions((current) => current.map((entry) => entry.id === rejectTarget.id ? authoritative : entry));
      setActionNotice(authoritative.status === "rejected" ? "" : `The request was not rejected. Current status: ${authoritative.status}.`);
      setRejectTarget(null); setRejectPassword(""); setRejectCode("");
      refreshHistory(version);
    } catch (cause) {
      setRejectError(cause instanceof Error ? cause.message : "The action could not be rejected.");
    } finally { setRejectSaving(false); }
  }

  function closeRejectDialog() {
    if (rejectSaving) return;
    setRejectTarget(null); setRejectPassword(""); setRejectCode(""); setRejectError("");
  }

  function closeConnectDialog() {
    setConnectDialogOpen(false);
    setDialogError("");
  }

  function closeGateDialog() {
    setPassword(""); setCode(""); setWritePassword(""); setWriteCode("");
    setDialogError("");
    setGateDialog(null);
  }

  function closeDisconnectDialog() {
    setDisconnectTarget(null);
    setDialogError("");
  }

  async function refreshFromDialog(closeDialog: () => void) {
    setSaving(true);
    const refreshed = await load();
    setSaving(false);
    if (refreshed) closeDialog();
    else setDialogError("MCP settings still could not be refreshed. Try again before making another change.");
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await submit("/api/admin/mcp/integrations", "POST", { clientId, name: clientName, applicationType, redirectUris: redirectUris.split(/\r?\n/).map((value) => value.trim()).filter(Boolean) });
    if (!result.requestSucceeded) setDialogError(result.error ?? "The application could not be connected.");
    else {
      setClientId(""); setClientName(""); setRedirectUris("");
      if (result.stateConfirmed) closeConnectDialog();
      else setDialogError("The connection request was accepted, but current MCP state could not be confirmed. Refresh settings before taking another action.");
    }
  }

  async function confirmGateChange() {
    if (!gateDialog || (!state && gateDialog.endsWith("on"))) return;
    const isAccess = gateDialog.startsWith("access");
    const enabled = gateDialog.endsWith("on");
    const result = await submit(isAccess ? "/api/admin/mcp/access" : "/api/admin/mcp/writes", "PATCH", enabled
      ? isAccess ? { enabled: true, password, code } : { enabled: true, password: writePassword, code: writeCode }
      : { enabled: false }, !enabled);
    if (!result.requestSucceeded) setDialogError(result.error ?? "The MCP gate could not be changed.");
    else if (result.stateConfirmed) closeGateDialog();
    else {
      setPassword(""); setCode(""); setWritePassword(""); setWriteCode("");
      setDialogError("The gate change was accepted, but current MCP state could not be confirmed. Refresh settings before taking another action.");
    }
  }

  async function disconnectIntegration() {
    if (!disconnectTarget) return;
    const result = await submit(`/api/admin/mcp/integrations/${disconnectTarget.id}`, "DELETE", {}, true);
    if (!result.requestSucceeded) setDialogError(result.error ?? "The application could not be disconnected.");
    else if (result.stateConfirmed) closeDisconnectDialog();
    else setDialogError("The disconnect request was accepted, but current MCP state could not be confirmed. Refresh settings before taking another action.");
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
      clientId: "<the HTTPS client ID registered with Auray>",
      scopes: ["mcp:diagnostic"],
      flow: "authorization_code",
      codeChallengeMethod: "S256",
    },
  }, null, 2) : "Configure the public MCP endpoint and OAuth issuer to generate this example.";

  return <div className="grid gap-8">
    <PageHeader title="MCP" description="Manage connected applications and the business actions they can request." />
    {error && <Feedback title="MCP settings need attention" action={<Button variant="quiet" disabled={loading || saving} onClick={() => void load()}>Refresh settings</Button>}>{error}</Feedback>}
    {loading && !state && !error ? <LoadingState label="Loading MCP settings" /> : state ? <>
      <section className="grid gap-5 border-b border-border pb-6" aria-labelledby="mcp-access-title">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h2 id="mcp-access-title" className="m-0 font-display text-title font-normal">MCP access</h2><p className="mb-0 mt-1 text-small text-text-muted">Availability and owner access are separate controls.</p></div>
          <div className="flex flex-wrap gap-2"><Badge tone={state.deploymentEnabled ? "success" : "warning"}>{state.deploymentEnabled ? "Service available" : "Service disabled"}</Badge><Badge tone={state.ownerAccessEnabled ? "success" : "neutral"}>{state.ownerAccessEnabled ? "Owner access on" : "Owner access off"}</Badge></div>
        </div>
        {!state.endpointConfigured && <p className="m-0 border border-warning-border bg-warning-bg p-3 text-small">The public endpoint or OAuth setup is incomplete. Ask your technical administrator to finish deployment setup before enabling access.</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <p className="m-0 max-w-prose text-small text-text-muted">Owner access controls whether connected applications can request authorization.</p>
          <Button variant={state.ownerAccessEnabled || mutationNeedsRefresh ? "danger" : "primary"} disabled={saving || (!mutationNeedsRefresh && !state.ownerAccessEnabled && (!state.endpointConfigured || !state.deploymentEnabled))} onClick={() => { setDialogError(""); setGateDialog(state.ownerAccessEnabled || mutationNeedsRefresh ? "access-off" : "access-on"); }}>{state.ownerAccessEnabled || mutationNeedsRefresh ? "Turn off access" : "Turn on access"}</Button>
        </div>
      </section>

      <section className="grid gap-4 border-b border-border pb-6" aria-labelledby="mcp-business-title">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h2 id="mcp-business-title" className="m-0 font-display text-title font-normal">Business changes</h2><p className="mb-0 mt-1 max-w-prose text-small text-text-muted">This owner gate is independent from deployment controls. Both must allow a change, along with the application’s permission.</p></div>
          <Badge tone={state.externalWritesEnabled ? "warning" : "neutral"}>{state.externalWritesEnabled ? "Business changes enabled" : "Business changes off"}</Badge>
        </div>
        <dl className="grid gap-3 text-small sm:grid-cols-2"><div><dt className="text-caption text-text-muted">Owner gate</dt><dd className="m-0">{state.writeGateEnabled ? "On" : "Off"}</dd></div><div><dt className="text-caption text-text-muted">Deployment and capability allowlist</dt><dd className="m-0">{state.writeDeploymentConfigured ? "Configured" : "Disabled or unavailable"}</dd></div></dl>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <p className="m-0 max-w-prose text-caption text-text-muted">Turning this gate off invalidates pending approvals. Enabling it requires owner password and authenticator verification.</p>
          <Button variant={state.writeGateEnabled || mutationNeedsRefresh ? "danger" : "secondary"} disabled={saving || (!mutationNeedsRefresh && !state.writeGateEnabled && !state.writeDeploymentConfigured)} onClick={() => { setDialogError(""); setGateDialog(state.writeGateEnabled || mutationNeedsRefresh ? "writes-off" : "writes-on"); }}>{state.writeGateEnabled || mutationNeedsRefresh ? "Turn off business changes" : "Turn on business changes"}</Button>
        </div>
      </section>

      <section className="grid gap-4 border-b border-border pb-6" aria-labelledby="mcp-integrations-title">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 id="mcp-integrations-title" className="m-0 font-display text-title font-normal">Connected applications</h2><p className="mb-0 mt-1 text-small text-text-muted">Registration identifies an application. It does not grant access.</p></div><Button disabled={saving || mutationNeedsRefresh} onClick={() => { setDialogError(""); setConnectDialogOpen(true); }}>Connect application</Button></div>
        {integrations.length === 0 ? <p className="m-0 border-y border-border py-5 text-small text-text-muted">No applications are connected yet.</p> : <ul className="m-0 divide-y divide-border p-0">{integrations.map((entry) => <li key={entry.id} className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div className="min-w-0"><div className="flex flex-wrap items-center gap-3"><h3 className="m-0 text-body-lg">{entry.name}</h3><Badge tone={entry.revoked ? "warning" : entry.consentedAt ? "success" : "neutral"}>{entry.revoked ? "Disconnected" : entry.consentedAt ? "Authorized" : "Registered"}</Badge></div><p className="mb-0 mt-1 break-all font-mono text-caption">{entry.clientId}</p><p className="mb-0 mt-1 text-caption text-text-muted">{entry.applicationType} · Last activity {entry.lastActivityAt ? new Date(entry.lastActivityAt).toLocaleString() : "None"}</p></div>
          <div className="flex flex-wrap items-center gap-2"><details className="group"><summary className="min-h-11 cursor-pointer px-3 py-2 text-small underline">Permissions and redirects</summary><div className="mt-2 grid min-w-0 gap-4 border border-border bg-surface-raised p-4 sm:min-w-[min(28rem,80vw)]">
            <div><h4 className="m-0 text-small">Redirect addresses</h4><ul className="mb-0 mt-2 grid gap-1 break-all pl-5 text-caption">{entry.redirects.map((uri) => <li key={uri}><code>{uri}</code></li>)}</ul></div>
            {!entry.revoked && entry.scopes.length > 0 && <fieldset className="grid gap-2 border-t border-border pt-3"><legend className="px-1 text-small">Available permissions · reductions only</legend>{scopes.filter((scope) => entry.scopes.includes(scope.id)).map((scope) => <label key={scope.id} className="flex gap-2 text-small"><input type="checkbox" checked={selectedScopes[entry.id]?.includes(scope.id) ?? false} onChange={(event) => setSelectedScopes((current) => ({ ...current, [entry.id]: event.target.checked ? [...(current[entry.id] ?? []), scope.id] : (current[entry.id] ?? []).filter((value) => value !== scope.id) }))} /><span><strong>{scope.label}</strong><span className="block text-caption text-text-muted">{scope.description}</span></span></label>)}<Button className="justify-self-start" variant="secondary" disabled={saving || !selectedScopes[entry.id] || selectedScopes[entry.id]?.length === 0 || selectedScopes[entry.id]?.length === entry.scopes.length} onClick={() => void submit(`/api/admin/mcp/integrations/${entry.id}/scopes`, "PATCH", { scopes: selectedScopes[entry.id] }, true)}>Save reduced permissions</Button></fieldset>}{!entry.revoked && entry.scopes.length === 0 && <p className="m-0 border-t border-border pt-3 text-caption text-text-muted">No permissions have been granted.</p>}
          </div></details>{!entry.revoked && <Button variant="danger" disabled={saving} onClick={() => { setDialogError(""); setDisconnectTarget(entry); }}>Disconnect application</Button>}</div>
        </li>)}</ul>}
      </section>

      <section className="grid gap-4 border-b border-border pb-6" aria-labelledby="mcp-approvals-title">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 id="mcp-approvals-title" className="m-0 font-display text-title font-normal">Pending approvals</h2><p className="mb-0 mt-1 text-small text-text-muted">Open a request to inspect the exact changes, expected state and approval requirements.</p></div><Badge tone={actions.length ? "warning" : "neutral"}>{actions.length} pending</Badge></div>
        {actionsError && <Feedback title="Pending approvals unavailable">{actionsError}</Feedback>}
        {actionNotice && <Feedback title="Approval decision">{actionNotice}</Feedback>}
        {actionsLoading && actions.length === 0 && !actionsError ? <p className="m-0 border-y border-border py-5 text-small text-text-muted">Loading pending approvals…</p> : actions.length === 0 && !actionsError ? <p className="m-0 border-y border-border py-5 text-small text-text-muted">No pending approvals.</p> : <ul className="m-0 divide-y divide-border p-0">{actions.map((action) => <li key={action.id} className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"><div><div className="flex flex-wrap items-center gap-2"><h3 className="m-0 text-body">{action.capability.replaceAll("_", " ")}</h3><Badge tone="warning">{action.risk} risk</Badge></div><p className="mb-0 mt-1 text-small text-text-muted">{action.integrationName ?? "Connected application"} · expires {new Date(action.expiresAt).toLocaleString()}</p><p className="mb-0 mt-2 max-w-prose text-small"><strong>Impact</strong> {actionConsequence(action)}</p><p className="mb-0 mt-1 max-w-prose text-caption text-text-muted">{action.authorizationBasis === "integration_delegated" ? "Uses owner-granted delegation. Auray cannot independently verify the application’s client confirmation." : "Requires independent owner approval in Auray Admin."}</p></div><div className="flex flex-wrap gap-2"><a className="inline-flex min-h-11 items-center justify-center border border-border px-4 py-2 text-small underline" href={`/mcp/approvals/${action.id}`}>Review request</a>{action.risk === "sensitive" && <Button variant="danger" disabled={rejectSaving} onClick={() => { setRejectError(""); setRejectTarget(action); }}>Reject request</Button>}</div></li>)}</ul>}
      </section>

      <section className="border-b border-border pb-6" aria-labelledby="mcp-activity-title">
        <details><summary id="mcp-activity-title" className="min-h-11 cursor-pointer text-title">Recent activity ({activity.length + actionActivity.length})</summary>
          {activityError && <Feedback title="Some MCP history is unavailable">{activityError}</Feedback>}
          {activity.length === 0 && actionActivity.length === 0 && !activityError ? <p className="mb-0 mt-3 text-small text-text-muted">No MCP activity recorded.</p> : <div className="mt-3 grid gap-5">
            {activity.length > 0 && <div><h3 className="m-0 text-body">Application activity</h3><ul className="mb-0 mt-2 grid gap-2 p-0">{activity.map((entry, index) => <li key={`${entry.action}-${entry.occurredAt}-${index}`} className="flex flex-wrap justify-between gap-2 border-b border-border py-2 text-small"><span>{entry.action.startsWith("tool.") ? `${entry.outcome === "succeeded" ? "Attempted" : entry.outcome === "denied" ? "Denied" : "Failed"} ${entry.action.endsWith("write") ? "change" : "read"} · ${entry.details.tool ?? "tool"}` : entry.action.replaceAll(".", " ")} · {entry.clientName ?? "Auray"} · {entry.outcome}</span><time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time></li>)}</ul><p className="mb-0 mt-2 text-caption text-text-muted">Tool arguments and results are excluded from this history.</p></div>}
            {actionActivity.length > 0 && <div><h3 className="m-0 text-body">Approval and action activity</h3><ul className="mb-0 mt-2 grid gap-2 p-0">{actionActivity.map((entry, index) => <li key={`${entry.details.actionId}-${entry.action}-${entry.occurredAt}-${index}`} className="grid gap-1 border-b border-border py-2 text-small sm:grid-cols-[1fr_auto]"><span><strong>{entry.action.replaceAll("_", " ")}</strong> · {entry.details.capability.replaceAll("_", " ")} · {entry.clientName} · {entry.outcome} · {entry.details.status}<br /><span className="text-caption text-text-muted">Target {entry.details.target} · {entry.details.risk} risk</span></span><time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time></li>)}</ul></div>}
          </div>}
        </details>
      </section>

      <details className="border-b border-border pb-6" aria-labelledby="mcp-advanced-title">
        <summary id="mcp-advanced-title" className="min-h-11 cursor-pointer font-display text-title">Advanced configuration</summary>
        <div className="grid gap-6 pt-4">
          <section className="grid gap-3" aria-labelledby="mcp-connection-title"><h3 id="mcp-connection-title" className="m-0 text-body-lg">Connection configuration</h3><p className="m-0 text-small text-text-muted">Use these values in a compatible MCP client. This example contains no access token or persistent secret.</p>
            <dl className="grid gap-3 border border-border bg-surface-raised p-4 text-small"><div><dt className="text-caption text-text-muted">MCP endpoint</dt><dd className="m-0 break-all font-mono">{state.endpoint ?? "Not configured"}</dd></div><div><dt className="text-caption text-text-muted">Authorization server</dt><dd className="m-0 break-all font-mono">{state.issuer ?? "Not configured"}</dd></div></dl>
            <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={!state.endpoint} onClick={() => { if (state.endpoint) void copyValue("endpoint", state.endpoint); }}>{copied === "endpoint" ? "Copied endpoint" : "Copy endpoint"}</Button><Button variant="secondary" disabled={!state.endpoint || !state.issuer} onClick={() => void copyValue("config", connectionExample)}>{copied === "config" ? "Copied configuration" : "Copy configuration"}</Button></div><pre className="m-0 overflow-x-auto border border-border bg-surface-raised p-3 text-caption">{connectionExample}</pre><p className="m-0 text-caption text-text-muted">Client configuration formats differ. The client must support the protocol and OAuth requirements listed below.</p>
          </section>
          <section className="grid gap-3 border-t border-border pt-5" aria-labelledby="mcp-permissions-title"><h3 id="mcp-permissions-title" className="m-0 text-body-lg">Available permissions</h3><ul className="m-0 grid gap-2 pl-5 text-small">{scopes.map((scope) => <li key={scope.id}><strong>{scope.label}</strong> <code className="text-caption">{scope.id}</code><span className="block text-caption text-text-muted">{scope.description}</span></li>)}</ul><p className="m-0 text-small text-text-muted">Permission changes are checked on every request. Reducing a grant invalidates tokens containing removed permissions. Enabling access does not enable business changes.</p></section>
          <section className="grid gap-3 border-t border-border pt-5" aria-labelledby="mcp-setup-title"><h3 id="mcp-setup-title" className="m-0 text-body-lg">Connection requirements</h3><p className="m-0 text-small">Auray uses Streamable HTTP and OAuth authorization code with S256 PKCE and RFC 8707 resource indicators. The application must match its registered client ID and exact redirect URI. Web redirects use HTTPS. Native HTTP redirects accept literal 127.0.0.1 or [::1] loopback addresses, not localhost.</p><p className="m-0 text-small">Client identity is owner-entered and is not verified by its name or logo. Client-initiated metadata and dynamic registration are disabled. Registration does not grant access. The owner reviews requested permissions and approves authorization with a password and authenticator code. Each tool requires its own active grant. Product images remain manual owner operations. Refund initiation remains blocked.</p><p className="m-0 text-small">Sensitive proposals use explicitly granted delegation or the alternate independent owner approval flow. Delegation lets the application execute eligible proposals after its client confirmation. Auray cannot verify that client confirmation independently.</p><p className="m-0 text-small text-text-muted">If connection fails, verify the endpoint and issuer, exact client ID and redirect URI, client support for PKCE and resource indicators, and that owner access is on. The diagnostic permission is only needed for transport diagnostics.</p></section>
        </div>
      </details>
    </> : <Feedback title="MCP settings are unavailable" action={<div className="flex flex-wrap gap-2"><Button variant="danger" onClick={() => { setDialogError(""); setGateDialog("access-off"); }}>Turn off access</Button><Button variant="danger" onClick={() => { setDialogError(""); setGateDialog("writes-off"); }}>Turn off business changes</Button><Button variant="quiet" disabled={loading} onClick={() => void load()}>Refresh settings</Button></div>}>Reload the current state or use a protective control to disable MCP access or business changes.</Feedback>}

    <Dialog open={connectDialogOpen} labelledBy="mcp-connect-dialog-title" describedBy="mcp-connect-dialog-description" cancelDisabled={saving} onCancel={closeConnectDialog} className="shadow-overlay">
      <h2 id="mcp-connect-dialog-title" className="m-0 font-display text-title font-normal">Connect application</h2><p id="mcp-connect-dialog-description" className="mt-3 text-small text-text-muted">Registration does not grant access. The owner still reviews each authorization request.</p>
      {dialogError && <p role="alert" className="mt-4 border border-danger-border bg-danger-bg p-3 text-small">{dialogError}</p>}
      <form className="mt-5 grid gap-4" onSubmit={(event) => void register(event)}>
        <InputField id="client-id" label="Client ID" value={clientId} onChange={setClientId} hint="HTTPS URI with a non-root path. This identifies the app and is not proof of identity." />
        <InputField id="client-name" label="Application name" value={clientName} onChange={setClientName} />
        <Select id="client-type" label="Application type" value={applicationType} onChange={(event) => setApplicationType(event.currentTarget.value)}><option value="native">Native app</option><option value="web">Web app</option></Select>
        <Textarea id="redirect-uris" label="Redirect URIs" value={redirectUris} onChange={(event) => setRedirectUris(event.currentTarget.value)} hint="One per line. Web redirects use HTTPS. Native HTTP redirects use literal loopback IPs." />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button type="button" variant="secondary" disabled={saving} onClick={closeConnectDialog}>Cancel</Button>{mutationNeedsRefresh ? <Button type="button" disabled={saving || loading} onClick={() => void refreshFromDialog(closeConnectDialog)}>Refresh settings</Button> : <Button type="submit" disabled={saving || !clientId || !clientName || !redirectUris.trim()}>{saving ? "Connecting…" : "Connect application"}</Button>}</div>
      </form>
    </Dialog>
    <Dialog open={gateDialog !== null} labelledBy="mcp-gate-dialog-title" describedBy="mcp-gate-dialog-description" cancelDisabled={saving} onCancel={closeGateDialog} className="shadow-overlay">
      <h2 id="mcp-gate-dialog-title" className="m-0 font-display text-title font-normal">{gateDialog === "access-on" ? "Turn on MCP access?" : gateDialog === "access-off" ? "Turn off MCP access?" : gateDialog === "writes-on" ? "Turn on business changes?" : "Turn off business changes?"}</h2>
      <p id="mcp-gate-dialog-description" className="mt-3 text-small text-text-muted">{gateDialog?.startsWith("writes") ? gateDialog === "writes-off" ? "Turning this off invalidates pending approvals. Deployment controls and application permissions remain separate." : "Enabling this owner gate still requires deployment configuration, capability allowlisting and an application permission." : gateDialog === "access-off" ? "Connected applications will no longer be able to request authorization." : "Owner password and authenticator verification are required to enable access."}</p>
      {dialogError && <p role="alert" className="mt-4 border border-danger-border bg-danger-bg p-3 text-small">{dialogError}</p>}
      {gateDialog?.endsWith("on") && <div className="mt-5 grid gap-3"><InputField id="mcp-gate-password" label="Confirm owner password" type="password" value={gateDialog.startsWith("access") ? password : writePassword} onChange={gateDialog.startsWith("access") ? setPassword : setWritePassword} /><InputField id="mcp-gate-code" label="Authenticator code" value={gateDialog.startsWith("access") ? code : writeCode} onChange={gateDialog.startsWith("access") ? setCode : setWriteCode} /></div>}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button variant="secondary" disabled={saving} onClick={closeGateDialog}>Cancel</Button>{mutationNeedsRefresh && <Button type="button" disabled={saving || loading} onClick={() => void refreshFromDialog(closeGateDialog)}>Refresh settings</Button>}{(!mutationNeedsRefresh || gateDialog?.endsWith("off")) && <Button variant={gateDialog?.endsWith("off") ? "danger" : "primary"} disabled={saving || (gateDialog?.endsWith("on") && (gateDialog.startsWith("access") ? (!password || !/^\d{6}$/.test(code)) : (!writePassword || !/^\d{6}$/.test(writeCode))))} onClick={() => void confirmGateChange()}>{saving ? "Saving…" : gateDialog?.endsWith("off") ? "Turn off" : "Confirm and turn on"}</Button>}</div>
    </Dialog>
    <Dialog open={disconnectTarget !== null} labelledBy="mcp-disconnect-title" describedBy="mcp-disconnect-description" cancelDisabled={saving} onCancel={closeDisconnectDialog} className="shadow-overlay">
      <h2 id="mcp-disconnect-title" className="m-0 font-display text-title font-normal">Disconnect application?</h2><p id="mcp-disconnect-description" className="mt-3 text-small text-text-muted">{disconnectTarget?.name} will be blocked from future requests immediately.</p>
      {dialogError && <p role="alert" className="mt-4 border border-danger-border bg-danger-bg p-3 text-small">{dialogError}</p>}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button variant="secondary" disabled={saving} onClick={closeDisconnectDialog}>Keep connected</Button>{mutationNeedsRefresh && <Button type="button" disabled={saving || loading} onClick={() => void refreshFromDialog(closeDisconnectDialog)}>Refresh settings</Button>}<Button variant="danger" disabled={saving} onClick={() => void disconnectIntegration()}>{saving ? "Disconnecting…" : "Disconnect application"}</Button></div>
    </Dialog>
    <Dialog open={rejectTarget !== null} labelledBy="mcp-reject-dialog-title" describedBy="mcp-reject-dialog-description" cancelDisabled={rejectSaving} onCancel={closeRejectDialog} className="shadow-overlay">
      <h2 id="mcp-reject-dialog-title" className="m-0 font-display text-title font-normal">Reject pending request?</h2>
      <p id="mcp-reject-dialog-description" className="mt-3 text-small text-text-muted">Review the proposal already loaded in the pending queue. The decision endpoint will verify that it is still pending and eligible.</p>
      {rejectTarget && <><p className="mt-4 mb-2 text-small"><strong>{rejectTarget.capability.replaceAll("_", " ")}</strong> · {rejectTarget.integrationName ?? "Connected application"}</p><dl className="grid max-h-56 gap-2 overflow-y-auto border border-border bg-surface-raised p-3 text-caption sm:grid-cols-[minmax(8rem,auto)_1fr]">{actionFields(rejectTarget).map(([label, value], index) => <div key={`${label}-${index}`} className="contents"><dt className="capitalize text-text-muted">{label}</dt><dd className="m-0 break-words">{value}</dd></div>)}</dl></>}
      {rejectError && <p role="alert" className="mt-4 border border-danger-border bg-danger-bg p-3 text-small">{rejectError}</p>}
      <div className="mt-5 grid gap-3"><InputField id="mcp-reject-password" label="Confirm owner password" type="password" value={rejectPassword} onChange={setRejectPassword} /><InputField id="mcp-reject-code" label="Authenticator code" value={rejectCode} onChange={setRejectCode} /></div>
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button variant="secondary" disabled={rejectSaving} onClick={closeRejectDialog}>Cancel</Button><Button variant="danger" disabled={rejectSaving || !rejectPassword || !/^\d{6}$/.test(rejectCode)} onClick={() => void rejectLoadedAction()}>{rejectSaving ? "Rejecting…" : "Reject request"}</Button></div>
    </Dialog>
  </div>;
}
