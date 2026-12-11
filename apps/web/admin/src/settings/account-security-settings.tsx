"use client";

import { useState, type FormEvent } from "react";
import { adminFetch } from "../client/admin-fetch";
import { Button } from "../components/button";
import { Feedback } from "../components/feedback";
import { Input } from "../components/form-field";

export function AccountSecuritySettings({ loginEmail }: { loginEmail: string }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordCode, setPasswordCode] = useState("");
  const [targetEmail, setTargetEmail] = useState("");
  const [emailPassword, setEmailPassword] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setStatus("");
    try {
      await adminFetch("/api/admin/auth/password/change", { method: "POST", body: JSON.stringify({ currentPassword, code: passwordCode, newPassword }) });
      setCurrentPassword(""); setNewPassword(""); setPasswordCode("");
      setStatus("Password changed. This browser remains signed in; other active sessions were signed out.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Password could not be changed."); }
    finally { setBusy(false); }
  }

  async function changeEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setStatus("");
    try {
      await adminFetch("/api/admin/auth/email/change", { method: "POST", body: JSON.stringify({ email: targetEmail, currentPassword: emailPassword, code: emailCode }) });
      setTargetEmail(""); setEmailPassword(""); setEmailCode("");
      setStatus("A verification link was sent to the new address. Your login email stays the same until you verify it.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Login email could not be changed."); }
    finally { setBusy(false); }
  }

  return <section className="mt-12 border-t border-border pt-8" aria-labelledby="account-security-title">
    <div className="mb-6 border-b border-border pb-4">
      <p className="eyebrow m-0 text-text-muted">Owner access</p>
      <h2 id="account-security-title" className="mb-0 mt-2 font-display text-display-sm font-normal leading-tight md:text-display-md">Account & Security</h2>
      <p className="mb-0 mt-2 max-w-2xl text-small text-text-muted">Manage the credentials used to sign in to Auray Admin.</p>
    </div>
    {status && <p className="mb-5 border border-border p-3 text-small" role="status">{status}</p>}
    {error && <Feedback title="Security change was not completed">{error}</Feedback>}
    <div className="mb-8 max-w-2xl">
      <p className="mb-1 text-caption text-text-muted">Admin login email</p>
      <p className="m-0 break-all text-small" aria-label="Current admin login email">{loginEmail || "Unavailable"}</p>
      <p className="mt-2 text-caption text-text-muted">This is separate from the customer support email and SendByte sender address.</p>
    </div>
    <div className="grid max-w-2xl gap-10">
      <form className="grid gap-4" onSubmit={(event) => void changePassword(event)} aria-label="Change admin password">
        <h2 className="m-0 font-display text-heading font-normal">Change password</h2>
        <Input id="security-current-password" label="Current password" type="password" autoComplete="current-password" required minLength={8} maxLength={256} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
        <Input id="security-new-password" label="New password" type="password" autoComplete="new-password" required minLength={8} maxLength={256} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
        <Input id="security-password-totp" label="Fresh authenticator code" inputMode="numeric" autoComplete="one-time-code" required minLength={6} maxLength={6} value={passwordCode} onChange={(event) => setPasswordCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
        <div><Button type="submit" disabled={busy || passwordCode.length !== 6}>{busy ? "Updating…" : "Change password"}</Button></div>
      </form>
      <form className="grid gap-4" onSubmit={(event) => void changeEmail(event)} aria-label="Change admin login email">
        <h2 className="m-0 font-display text-heading font-normal">Change login email</h2>
        <Input id="security-new-email" label="New login email" type="email" autoComplete="email" required maxLength={320} value={targetEmail} onChange={(event) => setTargetEmail(event.target.value)} />
        <Input id="security-email-password" label="Current password" type="password" autoComplete="current-password" required minLength={8} maxLength={256} value={emailPassword} onChange={(event) => setEmailPassword(event.target.value)} />
        <Input id="security-email-totp" label="Fresh authenticator code" inputMode="numeric" autoComplete="one-time-code" required minLength={6} maxLength={6} value={emailCode} onChange={(event) => setEmailCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
        <div><Button type="submit" disabled={busy || emailCode.length !== 6}>{busy ? "Sending…" : "Send verification link"}</Button></div>
      </form>
    </div>
  </section>;
}
