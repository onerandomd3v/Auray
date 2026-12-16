"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../components/button";
import { Feedback, LoadingState } from "../components/feedback";
import { Input } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { adminFetch } from "../client/admin-fetch";

type ConsentDetails = { interactionId: string; clientName: string; requestedScopes: string[]; availableScopes: string[]; expiresAt: string };
type ScopeOption = { id: string; label: string; description: string };

const scopeLabels: Record<string, ScopeOption> = {
  "mcp:diagnostic": { id: "mcp:diagnostic", label: "MCP diagnostic", description: "Check that the authorized transport is responding. No business data." },
  "analytics:read": { id: "analytics:read", label: "Business analytics", description: "Period metrics, trends, rankings and current operations." },
  "analytics:customers:read": { id: "analytics:customers:read", label: "Customer analytics", description: "Customer counts and cohorts." },
  "catalogue:read": { id: "catalogue:read", label: "Catalogue read", description: "Products, categories, variants and stored image details." },
  "catalogue:write": { id: "catalogue:write", label: "Catalogue changes", description: "Draft product and category changes." },
  "inventory:read": { id: "inventory:read", label: "Inventory read", description: "Variant stock and inventory alerts." },
  "inventory:adjust": { id: "inventory:adjust", label: "Inventory adjustments", description: "Stock changes." },
  "orders:read": { id: "orders:read", label: "Orders read", description: "Minimized order details and recent orders." },
  "fulfilment:read": { id: "fulfilment:read", label: "Fulfilment read", description: "Queues, order stages and history." },
  "fulfilment:write": { id: "fulfilment:write", label: "Fulfilment changes", description: "Fulfilment status changes." },
  "delivery:read": { id: "delivery:read", label: "Delivery read", description: "Delivery quotes and payment observations." },
  "delivery:write": { id: "delivery:write", label: "Delivery changes", description: "Delivery quote and payment updates." },
  "customers:read": { id: "customers:read", label: "Customer records", description: "Customer profiles and order history." },
  "customers:financial:read": { id: "customers:financial:read", label: "Customer financial history", description: "Customer purchase amounts and spend aggregates." },
  "actions:status": { id: "actions:status", label: "Action status", description: "The integration's own action status only." },
  "customers:correct": { id: "customers:correct", label: "Customer association correction", description: "Changes to customer and order associations." },
  "refunds:read": { id: "refunds:read", label: "Refund review", description: "Refund eligibility, status and history." },
  "refunds:initiate": { id: "refunds:initiate", label: "Refund initiation", description: "Initiate refunds." },
  "settings:read": { id: "settings:read", label: "Business settings read", description: "Customer-facing business contact settings." },
  "settings:write": { id: "settings:write", label: "Business settings changes", description: "Update business settings." },
};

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

  return <div className="grid gap-6">
    <PageHeader title="Connect an agent" description="Review what this application is asking to access." />
    {error && <Feedback title="Connection request needs attention">{error}</Feedback>}
    {!details ? <LoadingState label="Loading connection request" /> : <>
      <section className="grid gap-4 border border-border bg-surface-raised p-5" aria-labelledby="mcp-consent-client">
        <div><h2 id="mcp-consent-client" className="m-0 text-title">{details.clientName}</h2><p className="mb-0 mt-1 text-small text-text-muted">This app is requesting access to Auray.</p></div>
        <form className="grid gap-4" onSubmit={(event) => void decide(true, event)}>
          <fieldset className="grid gap-3 border border-border p-4">
            <legend className="px-1 text-body">Permissions requested</legend>
            {details.availableScopes.map((scope) => {
              const item = scopeLabels[scope];
              if (!item) return null;
              return <label key={scope} className="flex items-start gap-3 text-small"><input className="mt-1" type="checkbox" checked={selected.includes(scope)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, scope] : current.filter((value) => value !== scope))} /><span><strong>{item.label}</strong><br /><span className="text-text-muted">{item.description}</span></span></label>;
            })}
            {details.requestedScopes.some((scope) => !details.availableScopes.includes(scope)) && <p className="m-0 text-small text-warning">Some requested permissions are unavailable and will not be granted.</p>}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2"><Input id="mcp-consent-password" label="Confirm owner password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.currentTarget.value)} required /><Input id="mcp-consent-code" label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.currentTarget.value)} required /></div>
          <p className="m-0 text-caption text-text-muted">Approving requires your password and current authenticator code. You can choose fewer permissions than requested.</p>
          <div className="flex flex-wrap gap-3"><Button type="submit" disabled={saving || selected.length === 0 || !/^\d{6}$/.test(code)}>Approve selected permissions</Button><Button type="button" variant="secondary" disabled={saving} onClick={(event) => { event.preventDefault(); void decide(false); }}>Deny</Button></div>
        </form>
      </section>
    </>}
  </div>;
}
