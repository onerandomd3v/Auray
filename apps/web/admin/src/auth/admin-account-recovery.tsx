"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../components/button";
import { Input, Select } from "../components/form-field";

type Flow = "forgot" | "reset" | "verify-email";

export function AdminAccountRecovery({ flow }: { flow: Flow }) {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [proofType, setProofType] = useState<"totp" | "recovery_code">("totp");
  const [proof, setProof] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const parsedFlows = useRef(new Set<Flow>());

  useEffect(() => {
    if (flow === "forgot") return;
    if (parsedFlows.current.has(flow)) return;
    parsedFlows.current.add(flow);
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const supplied = fragment.get("token") ?? "";
    window.history.replaceState(null, "", window.location.pathname);
    if (/^[A-Za-z0-9_-]{43}$/.test(supplied)) setToken(supplied);
    else setError("This link is invalid or expired. Request a new link and try again.");
  }, [flow]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setStatus("");
    try {
      const endpoint = flow === "forgot" ? "/api/admin/auth/password/forgot" : flow === "reset" ? "/api/admin/auth/password/reset" : "/api/admin/auth/email/verify";
      const body = flow === "forgot" ? { email } : flow === "reset" ? { token, proofType, proof, password } : { token };
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", body: JSON.stringify(body) });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
        const detail = typeof root.error === "object" && root.error !== null ? root.error as Record<string, unknown> : root;
        throw new Error(typeof detail.message === "string" ? detail.message : "The request could not be completed.");
      }
      setToken(""); setProof(""); setPassword("");
      setStatus(flow === "forgot" ? "If that address belongs to an eligible Auray Admin account, a recovery link will be sent." : flow === "reset" ? "Password updated. Sign in with your new password and authenticator." : "Login email verified. Sign in again with the new address.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The request could not be completed. Try again."); }
    finally { setBusy(false); }
  }

  const title = flow === "forgot" ? "Forgot password" : flow === "reset" ? "Reset password" : "Verify login email";
  return <main className="grid min-h-screen place-items-center bg-surface px-5 py-10 text-text">
    <section className="w-full max-w-[34rem] border border-border bg-surface px-6 py-8 shadow-sm sm:px-10" aria-labelledby="recovery-title">
      <div className="mb-8 flex items-center gap-3"><Image src="/logos/auray-mark-olive.svg" alt="" width={42} height={36} priority /><Image src="/logos/auray-wordmark-olive.svg" alt="auray" width={130} height={35.5} priority /></div>
      <p className="eyebrow m-0 text-text-muted">Owner access</p>
      <h1 id="recovery-title" className="mb-2 mt-2 font-display text-display font-normal">{title}</h1>
      <p className="mb-6 mt-0 text-small text-text-muted">{flow === "forgot" ? "Request a password recovery link for your Admin account." : flow === "reset" ? "The reset link alone does not grant access. Verify with your authenticator or an unused recovery code." : "Verifying your new login address will sign out other active sessions."}</p>
      {error && <p role="alert" className="mb-5 border border-danger p-3 text-small">{error}</p>}
      {status ? <p role="status" className="border border-border p-3 text-small">{status}</p> : <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
        {flow === "forgot" && <Input id="forgot-email" label="Admin login email" type="email" autoComplete="username" required maxLength={320} value={email} onChange={(event) => setEmail(event.target.value)} />}
        {flow === "reset" && token && <>
          <Select id="reset-proof-type" label="Verification method" value={proofType} onChange={(event) => setProofType(event.target.value as "totp" | "recovery_code")}>
            <option value="totp">Authenticator code</option><option value="recovery_code">Unused recovery code</option>
          </Select>
          <Input id="reset-proof" label={proofType === "totp" ? "Six-digit authenticator code" : "Recovery code"} inputMode={proofType === "totp" ? "numeric" : undefined} autoComplete="one-time-code" required minLength={proofType === "totp" ? 6 : 22} maxLength={proofType === "totp" ? 6 : 22} value={proof} onChange={(event) => setProof(proofType === "totp" ? event.target.value.replace(/\D/g, "").slice(0, 6) : event.target.value.trim().slice(0, 22))} />
          <Input id="reset-new-password" label="New password" type="password" autoComplete="new-password" required minLength={8} maxLength={256} value={password} onChange={(event) => setPassword(event.target.value)} />
        </>}
        {flow === "verify-email" && token && <p className="m-0 text-small">Select below to confirm the new login email address.</p>}
        {flow !== "forgot" && !token && <p className="m-0 text-small">Open the complete link from your email or request a new one.</p>}
        <Button type="submit" disabled={busy || flow !== "forgot" && !token}>{busy ? "Working…" : flow === "forgot" ? "Send recovery link" : flow === "reset" ? "Reset password" : "Verify email"}</Button>
      </form>}
      <Link className="mt-5 inline-flex min-h-11 items-center text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/login">Return to sign in</Link>
    </section>
  </main>;
}
