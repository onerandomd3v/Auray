"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../components/button";
import { Feedback, LoadingState } from "../components/feedback";
import { Input } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { adminFetch } from "../client/admin-fetch";

type ConsentDetails = { interactionId: string; clientName: string; requestedScopes: string[]; availableScopes: string[]; expiresAt: string; scopeDescriptions?: Record<string, string> };
type ScopeOption = { id: string; label: string; description: string };

const scopeLabels: Record<string, ScopeOption> = {
  "mcp:diagnostic": { id: "mcp:diagnostic", label: "MCP diagnostic", description: "Check that the authorized transport is responding. No business data." },
  "analytics:read": { id: "analytics:read", label: "Business analytics", description: "Read period metrics, sales trends, product rankings and current operations." },
  "analytics:customers:read": { id: "analytics:customers:read", label: "Customer analytics", description: "Read customer cohort and trend sections when the customer-read feature is enabled." },
  "catalogue:read": { id: "catalogue:read", label: "Catalogue read", description: "Read bounded product, category, variant and existing public image metadata. Stock quantities also require inventory read." },
  "catalogue:write": { id: "catalogue:write", label: "Catalogue changes", description: "Allowlisted catalogue changes need active write gates. Sensitive changes need delegated execution authority or independent owner approval and current state checks." },
  "inventory:read": { id: "inventory:read", label: "Inventory read", description: "Read inventory alerts and stock quantities included with catalogue variant details." },
  "inventory:adjust": { id: "inventory:adjust", label: "Inventory adjustments", description: "Must be granted with inventory:read. Execution needs delegated authority or independent owner approval and a current revision check." },
  "orders:read": { id: "orders:read", label: "Orders read", description: "Search and read order details and recent order summaries. Customer fields require customers:read and the customer-read feature gate." },
  "fulfilment:read": { id: "fulfilment:read", label: "Fulfilment read", description: "Read the bounded fulfilment queue and fulfilment status. Delivery details also require delivery read." },
  "fulfilment:write": { id: "fulfilment:write", label: "Fulfilment changes", description: "Allowlisted fulfilment transitions need explicit owner approval and current order-state checks." },
  "delivery:read": { id: "delivery:read", label: "Delivery read", description: "Read delivery quote metadata and allowlisted delivery state and history. Free-form notes are omitted." },
  "delivery:write": { id: "delivery:write", label: "Delivery changes", description: "Allowlisted delivery changes need explicit owner approval. Delivery payments remain separate from product payment." },
  "customers:read": { id: "customers:read", label: "Customer records", description: "Read minimized customer directory, correction targets and gated order customer details. Requires the customer-read feature gate." },
  "customers:financial:read": { id: "customers:financial:read", label: "Customer financial history", description: "Additional permission for customer spend and order financial history. Also requires customers:read." },
  "actions:status": { id: "actions:status", label: "Action status", description: "Read this integration's own action status and authorized safe results. This cannot execute or retry an action." },
  "actions:delegate": { id: "actions:delegate", label: "Conversational execution authority", description: "Lets this integration execute eligible sensitive proposals after its AI client presents them for confirmation, without a separate Auray Admin verification for each action. Auray cannot independently verify a client confirmation. Customer corrections and high-impact operations remain outside this authority. You can revoke it by reducing this permission." },
  "customers:correct": { id: "customers:correct", label: "Customer association correction", description: "Allowlisted association corrections need fresh owner approval and current association checks." },
  "refunds:read": { id: "refunds:read", label: "Refund review", description: "Read bounded refund review items, allowlisted lifecycle history and safe refund summaries." },
  "refunds:initiate": { id: "refunds:initiate", label: "Refund initiation", description: "Unavailable until high-impact owner verification and durable provider-intent safeguards are reviewed." },
  "settings:read": { id: "settings:read", label: "Business settings read", description: "Read only the public allowlisted business contact settings." },
  "settings:write": { id: "settings:write", label: "Business settings changes", description: "Allowlisted public setting changes need explicit owner approval and a current version check." },
};

const readPermissions = ["mcp:diagnostic", "analytics:read", "analytics:customers:read", "catalogue:read", "inventory:read", "orders:read", "fulfilment:read", "delivery:read", "customers:read", "customers:financial:read", "refunds:read", "settings:read", "actions:status"];
const mutationPermissions = ["catalogue:write", "inventory:adjust", "fulfilment:write", "delivery:write", "customers:correct", "settings:write", "refunds:initiate"];
const delegationEligiblePermissions = ["catalogue:write", "inventory:adjust", "fulfilment:write", "delivery:write", "settings:write"];

export function McpConsentPage({ interactionId }: { interactionId: string }) {
  const [details, setDetails] = useState<ConsentDetails | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void adminFetch<{ data: ConsentDetails }>(`/api/admin/mcp/interactions/${encodeURIComponent(interactionId)}`)
      .then((payload) => {
        if (!payload.data) throw new Error("This connection request is no longer available.");
        if (active) {
          setDetails(payload.data);
          setSelected(payload.data.availableScopes.includes("mcp:diagnostic") ? ["mcp:diagnostic"] : []);
        }
      })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "The connection request could not be loaded."); });
    return () => { active = false; };
  }, [interactionId]);

  async function decide(approve: boolean, event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!details) return;
    setSaving(true);
    setError("");
    try {
      const payload = await adminFetch<{ data: { redirectTo?: string } }>(`/api/admin/mcp/interactions/${encodeURIComponent(interactionId)}`, {
        method: "POST",
        body: JSON.stringify(approve ? { approve: true, scopes: selected, password, code } : { approve: false }),
      });
      if (!payload.data?.redirectTo) throw new Error("Your decision could not be saved.");
      window.location.assign(payload.data.redirectTo);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your decision could not be saved.");
      setSaving(false);
    }
  }

  const delegationNeedsWriteScope = selected.includes("actions:delegate") && !selected.some((scope) => delegationEligiblePermissions.includes(scope));

  return <div className="grid gap-6">
    <PageHeader title="Connect an agent" description="Review what this application is asking to access." />
    {error && <Feedback title="Connection request needs attention">{error}</Feedback>}
    {!details ? <LoadingState label="Loading connection request" /> : <>
      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-consent-client">
        <div><h2 id="mcp-consent-client" className="m-0 text-title">{details.clientName}</h2><p className="mb-0 mt-1 text-small text-text-muted">This app is requesting access to Auray.</p></div>
        <form className="grid gap-4" onSubmit={(event) => void decide(true, event)}>
          <fieldset className="grid gap-3 border border-border p-4">
            <legend className="px-1 text-body">Permissions requested</legend>
            {([["Read access", readPermissions], ["Business mutation permissions", mutationPermissions], ["Delegated conversational execution", ["actions:delegate"]]] as const).map(([group, groupScopes]) => <div key={group} className="grid gap-3">
              <h3 className="m-0 text-body">{group}</h3>
              {details.availableScopes.filter((scope) => (groupScopes as readonly string[]).includes(scope)).map((scope) => {
              const item = scopeLabels[scope];
              if (!item) return null;
              return <label key={scope} className="flex items-start gap-3 text-small"><input className="mt-1" type="checkbox" checked={selected.includes(scope)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, scope] : current.filter((value) => value !== scope))} /><span><strong>{item.label}</strong><br /><span className="text-text-muted">{details.scopeDescriptions?.[scope] ?? item.description}</span></span></label>;
              })}
            </div>)}
            {details.requestedScopes.some((scope) => !details.availableScopes.includes(scope)) && <p className="m-0 text-small text-warning">Some requested permissions are unavailable and will not be granted.</p>}
          </fieldset>
          {delegationNeedsWriteScope && <p className="m-0 text-small text-warning">Choose at least one available business mutation permission to grant conversational execution authority.</p>}
          <div className="grid gap-4 sm:grid-cols-2"><Input id="mcp-consent-password" label="Confirm owner password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.currentTarget.value)} required /><Input id="mcp-consent-code" label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.currentTarget.value)} required /></div>
          <p className="m-0 text-caption text-text-muted">Approving requires your password and current authenticator code. You can choose fewer permissions than requested.</p>
          <div className="flex flex-wrap gap-3"><Button type="submit" disabled={saving || selected.length === 0 || delegationNeedsWriteScope || !/^\d{6}$/.test(code)}>Approve selected permissions</Button><Button type="button" variant="secondary" disabled={saving} onClick={(event) => { event.preventDefault(); void decide(false); }}>Deny</Button></div>
        </form>
      </section>
    </>}
  </div>;
}
