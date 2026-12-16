"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert, Feedback } from "../components/feedback";
import { Button } from "../components/button";
import { TextField } from "../components/form-field";
import { AdminHttpError, adminFetch } from "../client/admin-fetch";
import { EnrollmentSetup } from "./enrollment-setup";

type AuthStep = "password" | "verify" | "recovery" | "recover-enroll" | "codes";
type Challenge = Readonly<{ nextStep: "enroll" | "verify" | "recovery"; provisioningUri?: string; totpSecret?: string; expiresInSeconds?: number }>;
type RecoveryEnrollment = Readonly<{ provisioningUri?: string; totpSecret?: string; requiresPasswordSetup: boolean; expiresInSeconds?: number }>;
type SafeError = Readonly<{ message?: string }>;

async function responseData<T>(response: Response): Promise<T> {
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
    const error = typeof root.error === "object" && root.error !== null ? root.error as SafeError : root as SafeError;
    throw new Error(typeof error.message === "string" ? error.message : "Sign-in could not be completed. Try again.");
  }
  return payload as T;
}

export function AdminSignIn({ resumeRecovery = false, returnTo = "/" }: { resumeRecovery?: boolean; returnTo?: string }) {
  const [step, setStep] = useState<AuthStep>(resumeRecovery ? "recover-enroll" : "password");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [enrollment, setEnrollment] = useState<RecoveryEnrollment | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordSetup, setPasswordSetup] = useState("");
  const [proof, setProof] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<readonly string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recoveryGrantReady, setRecoveryGrantReady] = useState(resumeRecovery);
  const [enrollmentExpiresAt, setEnrollmentExpiresAt] = useState<number | null>(null);
  const submissionLock = useRef(false);
  const enrollmentExpiryTimer = useRef<number | null>(null);
  const enrollmentExpiryGeneration = useRef(0);
  const enrollmentCompleted = useRef(false);

  function clearEnrollmentExpiry() {
    enrollmentExpiryGeneration.current += 1;
    if (enrollmentExpiryTimer.current !== null) {
      window.clearTimeout(enrollmentExpiryTimer.current);
      enrollmentExpiryTimer.current = null;
    }
    setEnrollmentExpiresAt(null);
  }

  function clearCompletedEnrollment() {
    enrollmentCompleted.current = true;
    clearEnrollmentExpiry();
    setChallenge(null);
    setEnrollment(null);
    setRecoveryGrantReady(false);
    setProof("");
    setPasswordSetup("");
  }

  function beginSubmission(): boolean {
    if (submissionLock.current) return false;
    submissionLock.current = true;
    setBusy(true);
    setError("");
    return true;
  }

  function endSubmission() {
    submissionLock.current = false;
    setBusy(false);
  }

  function restartSignIn(message?: string) {
    clearEnrollmentExpiry();
    enrollmentCompleted.current = false;
    setChallenge(null);
    setEnrollment(null);
    setRecoveryGrantReady(false);
    setProof("");
    setPassword("");
    setPasswordSetup("");
    setRecoveryCodes([]);
    setStep("password");
    setError(message ?? "");
  }

  function isChallengeFailure(reason: unknown): boolean {
    return reason instanceof AdminHttpError && reason.status === 401;
  }

  async function beginSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!beginSubmission()) return;
    enrollmentCompleted.current = false;
    try {
      const response = await fetch("/api/admin/auth/login", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", cache: "no-store", body: JSON.stringify({ email, password }) });
      const result = await responseData<Challenge>(response);
      setChallenge(result);
      setEnrollmentExpiresAt(result.nextStep === "enroll" && Number.isFinite(result.expiresInSeconds) ? Date.now() + Number(result.expiresInSeconds) * 1000 : null);
      setPassword("");
      setStep(result.nextStep === "recovery" ? "recovery" : "verify");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Sign-in could not be completed. Try again.");
    } finally { endSubmission(); }
  }

  async function completeTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!beginSubmission()) return;
    try {
      const result = await adminFetch<{ recoveryCodes?: string[] }>("/api/admin/auth/mfa/verify", { method: "POST", body: JSON.stringify({ code: proof }) });
      clearCompletedEnrollment();
      if (result.recoveryCodes?.length) { setRecoveryCodes(result.recoveryCodes); setStep("codes"); }
      else window.location.replace(returnTo);
    } catch (reason) {
      if (isChallengeFailure(reason)) restartSignIn("This authenticator challenge expired or could not be verified. Sign in again to get a fresh challenge.");
      else setError(reason instanceof Error ? reason.message : "The authenticator code could not be verified.");
    } finally { endSubmission(); }
  }

  async function beginRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!beginSubmission()) return;
    try {
      await adminFetch("/api/admin/auth/mfa/recovery", { method: "POST", body: JSON.stringify({ recoveryCode: proof }) });
      setRecoveryGrantReady(true);
      setProof("");
      setStep("recover-enroll");
      await fetchRecoveryEnrollment();
    } catch (reason) {
      if (isChallengeFailure(reason)) restartSignIn("The challenge expired or that recovery code is no longer available. Sign in again and use another unused recovery code.");
      else setError(reason instanceof Error ? reason.message : "Recovery could not be started.");
    } finally { endSubmission(); }
  }

  async function fetchRecoveryEnrollment() {
    try {
      const data = await adminFetch<RecoveryEnrollment>("/api/admin/auth/mfa/recovery-enrollment", { method: "POST" });
      setEnrollment(data);
      setEnrollmentExpiresAt(Number.isFinite(data.expiresInSeconds) ? Date.now() + Number(data.expiresInSeconds) * 1000 : null);
      setError("");
    } catch (reason) {
      if (isChallengeFailure(reason) || reason instanceof AdminHttpError && reason.status === 403) {
        restartSignIn("Recovery setup expired or could not be verified. Sign in again and use another unused recovery code to restart.");
      } else {
        setError(reason instanceof Error ? reason.message : "Recovery setup could not be loaded. Retry to resume setup.");
      }
    }
  }

  async function resumeRecoveryEnrollment() {
    if (!recoveryGrantReady || !beginSubmission()) return;
    try { await fetchRecoveryEnrollment(); }
    finally { endSubmission(); }
  }

  async function finishRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!beginSubmission()) return;
    try {
      const body: { code: string; password?: string } = { code: proof };
      if (enrollment?.requiresPasswordSetup) body.password = passwordSetup;
      const result = await adminFetch<{ recoveryCodes: string[] }>("/api/admin/auth/mfa/recovery-enrollment/confirm", { method: "POST", body: JSON.stringify(body) });
      clearCompletedEnrollment();
      setRecoveryCodes(result.recoveryCodes); setStep("codes");
    } catch (reason) {
      if (isChallengeFailure(reason)) restartSignIn("Recovery enrollment expired or was rejected. Sign in again and use another unused recovery code to restart.");
      else setError(reason instanceof Error ? reason.message : "Authenticator recovery could not be completed.");
    } finally { endSubmission(); }
  }

  useEffect(() => {
    if (resumeRecovery) void resumeRecoveryEnrollment();
  }, [resumeRecovery]);

  useEffect(() => {
    if (!enrollmentExpiresAt) return;
    const generation = ++enrollmentExpiryGeneration.current;
    const timeout = window.setTimeout(() => {
      if (generation !== enrollmentExpiryGeneration.current || enrollmentCompleted.current) return;
      enrollmentExpiryTimer.current = null;
      restartSignIn("Authenticator setup expired. Sign in again to restart safely.");
    }, Math.max(0, enrollmentExpiresAt - Date.now()));
    enrollmentExpiryTimer.current = timeout;
    return () => {
      window.clearTimeout(timeout);
      if (enrollmentExpiryTimer.current === timeout) enrollmentExpiryTimer.current = null;
    };
  }, [enrollmentExpiresAt]);

  function finishAndContinue() { window.location.replace(returnTo); }

  const title = step === "password" ? "Owner sign in" : step === "verify" ? challenge?.nextStep === "enroll" ? "Set up your authenticator" : "Verify your sign in" : step === "recovery" ? "Recover your authenticator" : step === "recover-enroll" ? "Set up a new authenticator" : "Save your recovery codes";

  return <main className="grid min-h-screen place-items-center bg-surface px-5 py-10 text-text">
    <section className="w-full max-w-[34rem] border border-border bg-surface px-6 py-8 shadow-sm sm:px-10" aria-labelledby="admin-sign-in-title">
      <div className="mb-8 flex items-center gap-3"><Image src="/logos/auray-mark-olive.svg" alt="" width={42} height={36} priority /><Image src="/logos/auray-wordmark-olive.svg" alt="auray" width={130} height={35.5} priority /></div>
      <p className="eyebrow m-0 text-text-muted">Owner access</p>
      <h1 id="admin-sign-in-title" className="mb-2 mt-2 font-display text-display font-normal">{title}</h1>
      <p className="mb-6 mt-0 text-small text-text-muted">Sign-in is protected with your owner password and authenticator.</p>
      {error && <Alert title="Could not continue">{error}</Alert>}

      {step === "password" && <form className="grid gap-4" onSubmit={(event) => void beginSignIn(event)}>
        <TextField id="admin-email" label="Email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={320} />
        <TextField id="admin-password" label="Password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} maxLength={256} />
        <Button type="submit" disabled={busy}>{busy ? "Checking…" : "Continue"}</Button>
        <Link className="min-h-11 content-center text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/forgot-password">Forgot password?</Link>
      </form>}

      {step === "verify" && <div className="grid gap-5">
        {challenge?.nextStep === "enroll" && <EnrollmentSetup title="Register an authenticator" provisioningUri={challenge.provisioningUri} totpSecret={challenge.totpSecret} />}
        <form className="grid gap-4" onSubmit={(event) => void completeTotp(event)}>
          <TextField id="admin-totp" label="Six-digit authenticator code" inputMode="numeric" autoComplete="one-time-code" value={proof} onChange={(event) => setProof(event.target.value.replace(/\D/g, "").slice(0, 6))} required minLength={6} maxLength={6} />
          <Button type="submit" disabled={busy || proof.length !== 6}>{busy ? "Verifying…" : challenge?.nextStep === "enroll" ? "Enable authenticator" : "Sign in"}</Button>
        </form>
        {challenge?.nextStep === "verify" && <Button variant="quiet" disabled={busy} onClick={() => { setProof(""); setError(""); setStep("recovery"); }}>Use a recovery code</Button>}
        <Button variant="quiet" disabled={busy} onClick={() => restartSignIn()}>Start sign in over</Button>
      </div>}

      {step === "recovery" && <form className="grid gap-4" onSubmit={(event) => void beginRecovery(event)}>
        <p className="m-0 text-small text-text-muted">Enter one unused recovery code. Auray will require a new authenticator before restoring access.</p>
        <TextField id="admin-recovery-code" label="Recovery code" autoComplete="one-time-code" value={proof} onChange={(event) => setProof(event.target.value.trim().slice(0, 22))} required minLength={22} maxLength={22} />
        <Button type="submit" disabled={busy || proof.length !== 22}>{busy ? "Starting recovery…" : "Continue recovery"}</Button>
        <Button type="button" variant="quiet" disabled={busy} onClick={() => restartSignIn()}>Start sign in over</Button>
      </form>}

      {step === "recover-enroll" && <div className="grid gap-5">
        {enrollment ? <>
          <EnrollmentSetup title="Register a replacement authenticator" provisioningUri={enrollment.provisioningUri} totpSecret={enrollment.totpSecret} />
          {enrollment.requiresPasswordSetup && <TextField id="admin-new-password" label="New owner password" type="password" autoComplete="new-password" value={passwordSetup} onChange={(event) => setPasswordSetup(event.target.value)} required minLength={8} maxLength={256} />}
          <form className="grid gap-4" onSubmit={(event) => void finishRecovery(event)}>
            <TextField id="admin-new-totp" label="Six-digit code from the new authenticator" inputMode="numeric" autoComplete="one-time-code" value={proof} onChange={(event) => setProof(event.target.value.replace(/\D/g, "").slice(0, 6))} required minLength={6} maxLength={6} />
            <Button type="submit" disabled={busy || proof.length !== 6 || enrollment.requiresPasswordSetup && passwordSetup.length < 8}>{busy ? "Finishing recovery…" : "Confirm new authenticator"}</Button>
          </form>
        </> : <Feedback title="Resume authenticator setup">Your recovery code has been accepted. Your recovery grant is private and can be resumed while it remains valid.</Feedback>}
        {!enrollment && <Button type="button" variant="secondary" disabled={busy} onClick={() => void resumeRecoveryEnrollment()}>{busy ? "Loading setup…" : "Retry setup"}</Button>}
        <Button type="button" variant="quiet" disabled={busy} onClick={() => restartSignIn("To restart recovery, sign in again and use a different unused recovery code.")}>Start sign in over</Button>
      </div>}

      {step === "codes" && <div className="grid gap-4">
        <Feedback title="Save these recovery codes">Each code works once. Store them somewhere private; they will not be shown again.</Feedback>
        <ul className="grid list-none gap-2 rounded-sm border border-border p-4 font-mono text-small">{recoveryCodes.map((code) => <li key={code}>{code}</li>)}</ul>
        <Button onClick={finishAndContinue}>Continue to dashboard</Button>
      </div>}
    </section>
  </main>;
}
