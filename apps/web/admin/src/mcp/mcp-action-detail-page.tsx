"use client";

import { useCallback, useEffect, useState } from "react";
import { adminFetch, apiData } from "../client/admin-fetch";
import { Button } from "../components/button";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { Input } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { actionConsequence, actionFields, type PendingAction } from "./mcp-action-summary";

type ActionDetail = PendingAction & {
  digest: string;
  outcome: string | null;
  safeResult: Record<string, unknown> | null;
  safeFailureCode: string | null;
};

export function McpActionDetailPage({ actionId }: { actionId: string }) {
  const [action, setAction] = useState<ActionDetail | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await adminFetch<{ data: ActionDetail }>(`/api/admin/mcp/actions/${encodeURIComponent(actionId)}`);
      setAction(apiData<ActionDetail>(response));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The action details could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [actionId]);

  useEffect(() => { void load(); }, [load]);

  async function decide(decision: "approved" | "rejected") {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await adminFetch<{ data: ActionDetail }>(`/api/admin/mcp/actions/${encodeURIComponent(actionId)}/decision`, {
        method: "POST", body: JSON.stringify({ decision, password, code }),
      });
      const authoritative = apiData<ActionDetail>(response);
      setAction(authoritative);
      setPassword("");
      setCode("");
      const notice = authoritative.status === decision
        ? decision === "approved" ? "Action approved. Execution remains subject to current authorization and state checks." : "Action rejected."
        : authoritative.status === "expired" ? "The action expired before the decision was recorded."
          : `The action is already ${authoritative.status}. The requested decision was not recorded.`;
      setNotice(notice);
      try { await load(); } catch { /* keep the authoritative response already displayed */ }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The action decision could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const executionAuthority = action?.status === "rejected" || action?.status === "expired" || action?.status === "revoked" || action?.status === "stale" || action?.status === "failed" || action?.status === "uncertain"
    ? `This request is ${action.status}.`
    : action?.authorizationBasis === "integration_delegated"
      ? "This application has owner-granted delegation. Auray cannot independently verify its client confirmation."
      : action?.authorizationBasis === "owner_verified"
        ? action.status === "approved" || action.status === "committed" ? "Independent owner approval was recorded in Auray Admin." : "Independent owner approval is required in Auray Admin."
        : "The application’s mutation permission applies.";

  return <div className="grid gap-5">
    <PageHeader title="Review business change" description="Check the exact request and its impact before deciding." />
    <a className="min-h-11 justify-self-start text-small underline" href="/mcp">Back to MCP</a>
    {error && <Feedback title="Request unavailable">{error}</Feedback>}
    {notice && <Feedback tone="success" title="Decision recorded">{notice}</Feedback>}
    {loading && !action ? <LoadingState label="Loading MCP action" /> : action ? <section className="grid gap-5 border-y border-border py-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="m-0 font-display text-title font-normal">{action.capability.replaceAll("_", " ")}</h2><p className="mb-0 mt-1 text-small text-text-muted">Requested by {action.integrationName ?? "Connected application"}</p></div><Badge tone={action.status === "committed" ? "success" : action.status === "pending" ? "warning" : "neutral"}>{action.status}</Badge></div>
      <div className="grid gap-2 border-l-2 border-olive pl-4"><p className="m-0 text-body"><strong>Impact</strong> {actionConsequence(action)}</p><p className="m-0 text-small text-text-muted">{executionAuthority}</p></div>
      <div><h3 className="mb-3 mt-0 text-body-lg">Exact proposed changes and expected state</h3><dl className="grid gap-2 border border-border bg-surface-raised p-4 text-small sm:grid-cols-[minmax(10rem,auto)_1fr]">{actionFields(action).map(([label, value], index) => <div key={`${label}-${index}`} className="contents"><dt className="font-medium capitalize">{label}</dt><dd className="m-0 break-words">{value}</dd></div>)}</dl></div>
      {action.status === "pending" && <div className="grid gap-4 border-t border-border pt-5"><p className="m-0 text-small text-text-muted">Your decision applies only to this immutable request. Different changes require a new request. Both decisions require your password and authenticator code.</p><div className="grid gap-3 sm:grid-cols-2"><Input id="mcp-action-detail-password" label="Confirm owner password" type="password" value={password} onChange={(event) => setPassword(event.currentTarget.value)} /><Input id="mcp-action-detail-code" label="Authenticator code" value={code} onChange={(event) => setCode(event.currentTarget.value)} /></div><div className="flex flex-wrap gap-2"><Button disabled={saving || !password || !/^\d{6}$/.test(code)} onClick={() => void decide("approved")}>Approve exact request</Button><Button variant="danger" disabled={saving || !password || !/^\d{6}$/.test(code)} onClick={() => void decide("rejected")}>Reject request</Button></div></div>}
      {(action.outcome || action.safeFailureCode || action.safeResult) && <div className="grid gap-2 border-t border-border pt-4 text-small">{action.outcome && <p className="m-0">Outcome: {action.outcome}</p>}{action.safeFailureCode && <p className="m-0">Failure code: <code>{action.safeFailureCode}</code></p>}{action.safeResult && <div><h3 className="m-0 text-body">Safe execution result</h3><dl className="mt-2 grid gap-2 sm:grid-cols-[minmax(10rem,auto)_1fr]">{Object.entries(action.safeResult).map(([key, value]) => <div key={key} className="contents"><dt className="capitalize">{key.replaceAll("_", " ")}</dt><dd className="m-0 break-words">{typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "Details omitted"}</dd></div>)}</dl></div>}</div>}
      <details className="border-t border-border pt-4"><summary className="min-h-11 cursor-pointer text-small underline">Request details</summary><dl className="mt-3 grid gap-2 text-small sm:grid-cols-[minmax(10rem,auto)_1fr]"><dt>Target</dt><dd className="m-0 break-all"><code>{action.target}</code></dd><dt>Risk</dt><dd className="m-0">{action.risk}</dd><dt>Created</dt><dd className="m-0">{new Date(action.createdAt).toLocaleString()}</dd><dt>Expires</dt><dd className="m-0">{new Date(action.expiresAt).toLocaleString()}</dd></dl></details>
    </section> : null}
  </div>;
}
