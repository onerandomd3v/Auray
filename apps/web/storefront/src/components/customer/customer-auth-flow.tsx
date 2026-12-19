"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../ui/button";
import { TextField } from "../ui/field";
import { Alert } from "../ui/alert";
import { customerRequest, friendlyCustomerError, safeCustomerDestination, type CustomerChallengeResponse, type CustomerVerificationResponse } from "../../lib/customer-portal";

type Props = { destination?: string; onAuthenticated?: (verification: CustomerVerificationResponse) => Promise<void> | void; heading?: string; compact?: boolean };
type Challenge = Pick<CustomerChallengeResponse, "challengeId" | "retryAfterSeconds">;

export function CustomerAuthFlow({ destination, onAuthenticated, heading = "Sign in to My Orders", compact = false }: Props) {
  const emailId = useId();
  const codeId = useId();
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (challenge) codeRef.current?.focus(); }, [challenge]);

  const requestCode = async (resend = false) => {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await customerRequest<CustomerChallengeResponse>("/api/customer/auth/challenges", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: email.trim() }) });
      if (!result.ok) { setError(friendlyCustomerError(result.code, result.response)); return; }
      if (resend && codeRef.current) codeRef.current.value = "";
      setChallenge({ challengeId: result.data.challengeId, retryAfterSeconds: result.data.retryAfterSeconds });
      setCooldown(result.data.retryAfterSeconds || 60);
      setMessage(resend ? "If this email can receive a sign-in code, a new code is on its way." : "If this email can receive a sign-in code, a code is on its way.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Please try again."); }
    finally { setBusy(false); }
  };

  const verify = async (form: FormData) => {
    const code = String(form.get("code") ?? "");
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await customerRequest<CustomerVerificationResponse>("/api/customer/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challengeId: challenge?.challengeId, code }) });
      if (!result.ok) { setError(friendlyCustomerError(result.code, result.response)); return; }
      if (onAuthenticated) await onAuthenticated(result.data);
      else window.location.assign(safeCustomerDestination(destination));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Please try again."); }
    finally { setBusy(false); }
  };

  return (
    <section aria-labelledby={`${emailId}-title`} className={`flex flex-col gap-5 ${compact ? "" : "rounded-lg border border-border bg-surface-raised p-5 sm:p-8"}`}>
      <div className="flex flex-col gap-2">
        <h2 id={`${emailId}-title`} className="font-display text-title text-text">{heading}</h2>
        <p className="text-small text-text-muted">Use your email to receive a one-time code. No password or account registration is needed.</p>
      </div>
      {error ? <Alert tone="danger" title="We couldn't sign you in">{error}</Alert> : null}
      {message ? <Alert tone="success">{message}</Alert> : null}
      {!challenge ? (
        <form onSubmit={(event) => { event.preventDefault(); void requestCode(); }} className="flex flex-col gap-5">
          <TextField id={emailId} label="Email address" type="email" autoComplete="email" required maxLength={320} value={email} onChange={(event) => setEmail(event.currentTarget.value)} />
          <Button type="submit" loading={busy} fullWidth>Send a sign-in code</Button>
        </form>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); void verify(new window.FormData(event.currentTarget)); }} className="flex flex-col gap-5">
          <p className="text-small text-text-muted">Enter the six-digit code sent to <span className="font-medium text-text">{email.trim()}</span>.</p>
          <TextField inputRef={codeRef} id={codeId} label="Six-digit verification code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required hint="The code expires after five minutes." />
          <Button type="submit" loading={busy} fullWidth>Verify email</Button>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button variant="link" disabled={busy || cooldown > 0} onClick={() => void requestCode(true)}>{cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}</Button>
            <Button variant="link" disabled={busy} onClick={() => { setChallenge(null); setCooldown(0); setMessage(""); setError(""); }}>Use a different email</Button>
          </div>
        </form>
      )}
      {!challenge ? <p className="text-caption text-text-muted">For privacy, the response is the same whether or not the email is already verified.</p> : null}
      {challenge ? <Cooldown seconds={cooldown} onTick={setCooldown} /> : null}
    </section>
  );
}

function Cooldown({ seconds, onTick }: { seconds: number; onTick: (value: number) => void }) {
  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => onTick(seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds, onTick]);
  return null;
}
