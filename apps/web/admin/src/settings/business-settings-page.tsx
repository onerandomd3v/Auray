"use client";

import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode, type FormEvent } from "react";
import React from "react";
import { AdminShell } from "../components/admin-shell";
import { Button } from "../components/button";
import { Feedback, LoadingState } from "../components/feedback";
import { Input, Textarea } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { businessSettingsAdapter, settingsErrorMessage, validateBusinessSettings, type BusinessSettings, type BusinessSettingsAdapter } from "./business-settings";
import { AccountSecuritySettings } from "./account-security-settings";

type Values = { businessName: string; supportEmail: string; supportPhone: string; whatsappUrl: string; businessAddress: string; lowStockThreshold: string };
type ShellComponent = ComponentType<{ children: ReactNode }>;
const empty: Values = { businessName: "", supportEmail: "", supportPhone: "", whatsappUrl: "", businessAddress: "", lowStockThreshold: "5" };

export function BusinessSettingsPage({ adapter = businessSettingsAdapter, Shell = AdminShell, loginEmail = "" }: { adapter?: BusinessSettingsAdapter; Shell?: ShellComponent; loginEmail?: string }) {
  const [values, setValues] = useState<Values>(empty);
  const [version, setVersion] = useState<number | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saveRetryable, setSaveRetryable] = useState(false);
  const [validation, setValidation] = useState("");
  const [success, setSuccess] = useState("");
  const [conflict, setConflict] = useState(false);
  const [readRetryAttempt, setReadRetryAttempt] = useState(0);
  const valuesRef = useRef(values);
  const draftRevisionRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const saveRequestRef = useRef(0);
  const loadRequestRef = useRef(0);
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  const load = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    setLoading(true); setLoadError(""); setSuccess("");
    try {
      const record = await adapter.get();
      if (requestId !== loadRequestRef.current) return;
      const nextValues = record ? toValues(record) : empty;
      valuesRef.current = nextValues;
      draftRevisionRef.current += 1;
      setLoaded(true);
      setInitialized(Boolean(record));
      setValues(nextValues);
      setVersion(record?.version ?? null);
      setSaveError("");
      setSaveRetryable(false);
      setConflict(false);
    } catch {
      if (requestId === loadRequestRef.current) setLoadError("Business settings could not be loaded. Try again.");
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
    }
  }, [adapter, readRetryAttempt]);
  useEffect(() => {
    void load();
    return () => { loadRequestRef.current += 1; };
  }, [load]);
  useEffect(() => {
    saveInFlightRef.current = false;
    setSaving(false);
    return () => {
      saveRequestRef.current += 1;
      saveInFlightRef.current = false;
    };
  }, [adapter]);

  function change<K extends keyof Values>(key: K, value: Values[K]) {
    const next = { ...valuesRef.current, [key]: value };
    valuesRef.current = next;
    draftRevisionRef.current += 1;
    setValues(next); setValidation(""); setSuccess("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await saveDraft();
  }

  async function saveDraft() {
    if (saveInFlightRef.current || loading) return;
    const submittedValues = { ...valuesRef.current };
    const issue = validateBusinessSettings(submittedValues);
    if (issue) { setValidation(issue); return; }
    saveInFlightRef.current = true;
    const requestId = ++saveRequestRef.current;
    const requestAdapter = adapterRef.current;
    const submittedRevision = draftRevisionRef.current;
    setSaving(true); setSaveError(""); setSaveRetryable(false); setSuccess(""); setConflict(false);
    try {
      const saved = await requestAdapter.save({ expectedVersion: version, businessName: submittedValues.businessName.trim(), supportEmail: blankToNull(submittedValues.supportEmail), supportPhone: blankToNull(submittedValues.supportPhone), whatsappUrl: blankToNull(submittedValues.whatsappUrl), businessAddress: blankToNull(submittedValues.businessAddress), lowStockThreshold: Number(submittedValues.lowStockThreshold) });
      if (requestId !== saveRequestRef.current || requestAdapter !== adapterRef.current) return;
      const savedValues = toValues(saved);
      setVersion(saved.version); setInitialized(true);
      if (draftRevisionRef.current === submittedRevision || valuesEqual(valuesRef.current, savedValues)) {
        valuesRef.current = savedValues;
        setValues(savedValues);
        setSuccess("Business settings saved.");
      } else {
        setSuccess("Business settings saved. Your newer edits are still unsaved.");
      }
    } catch (reason) {
      if (requestId !== saveRequestRef.current || requestAdapter !== adapterRef.current) return;
      setSaveError(settingsErrorMessage(reason));
      const status = reason instanceof Error && "status" in reason ? reason.status : undefined;
      setConflict(status === 409);
      setSaveRetryable(status !== 401 && status !== 409);
    } finally {
      if (requestId === saveRequestRef.current && requestAdapter === adapterRef.current) {
        saveInFlightRef.current = false;
        setSaving(false);
      }
    }
  }

  return <Shell>
    <PageHeader eyebrow="Store" title="Business settings" description="Manage the name and support details customers see on Auray." />
    {loading && <LoadingState label="Loading business settings" />}
    {!loading && loadError && !loaded && <Feedback title="Settings could not be loaded" action={<Button variant="quiet" onClick={() => setReadRetryAttempt((count) => count + 1)}>Try again</Button>}>{loadError}</Feedback>}
    {!loading && conflict && saveError && <Feedback title="Settings need attention" action={<Button variant="secondary" onClick={() => setReadRetryAttempt((count) => count + 1)}>Reload latest values</Button>}>{saveError}</Feedback>}
    {!loading && loaded && <form className="grid max-w-2xl gap-5" onSubmit={(event) => void submit(event)} aria-label="Business settings">
      {!conflict && saveError && <Feedback title="Settings were not saved" action={saveRetryable ? <Button type="button" variant="secondary" disabled={saving} onClick={() => void saveDraft()}>Retry save</Button> : undefined}>{saveError}</Feedback>}
      {loadError && <Feedback title="Settings could not be loaded" action={<Button type="button" variant="quiet" onClick={() => setReadRetryAttempt((count) => count + 1)}>Try loading again</Button>}>{loadError}</Feedback>}
      {success && <Feedback tone={success.includes("newer edits are still unsaved") ? "info" : "success"} title="Settings saved">{success}</Feedback>}
      {validation && <p role="alert" className="m-0 border border-danger p-3 text-small">{validation}</p>}
      {!initialized && <p className="m-0 text-small text-text-muted">Set up the customer-facing business details for the first time.</p>}
      <Input id="business-name" label="Business display name" required maxLength={400} value={values.businessName} onChange={(event) => change("businessName", event.target.value)} />
      <Input id="support-email" label="Customer support email" type="email" maxLength={320} value={values.supportEmail} onChange={(event) => change("supportEmail", event.target.value)} />
      <Input id="support-phone" label="Support phone" type="tel" hint="Use international format, for example +2348012345678." maxLength={16} value={values.supportPhone} onChange={(event) => change("supportPhone", event.target.value)} />
      <Input id="whatsapp-url" label="WhatsApp support URL" type="url" hint="Use a wa.me or api.whatsapp.com/send link." maxLength={2048} value={values.whatsappUrl} onChange={(event) => change("whatsappUrl", event.target.value)} />
      <Textarea id="business-address" label="Business address" maxLength={1000} value={values.businessAddress} onChange={(event) => change("businessAddress", event.target.value)} />
      <Input id="low-stock-threshold" label="Low-stock warning threshold" type="number" min={0} max={100000} step={1} hint="Warn when available stock is 0 or at or below this number. Available stock excludes reserved units." value={values.lowStockThreshold} onChange={(event) => change("lowStockThreshold", event.target.value)} />
      <p className="m-0 text-caption text-text-muted">The support email is a customer contact and does not change the transactional email sender.</p>
      <div><Button type="submit" disabled={saving || loading || conflict}>{saving ? "Saving…" : "Save settings"}</Button></div>
    </form>}
    <AccountSecuritySettings loginEmail={loginEmail} />
  </Shell>;
}

function toValues(record: BusinessSettings): Values { return { businessName: record.businessName, supportEmail: record.supportEmail ?? "", supportPhone: record.supportPhone ?? "", whatsappUrl: record.whatsappUrl ?? "", businessAddress: record.businessAddress ?? "", lowStockThreshold: String(record.lowStockThreshold ?? 5) }; }
function blankToNull(value: string) { return value.trim() || null; }
function valuesEqual(left: Values, right: Values) { return (Object.keys(empty) as Array<keyof Values>).every((key) => left[key] === right[key]); }
