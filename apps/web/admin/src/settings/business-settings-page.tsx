"use client";

import { useCallback, useEffect, useState, type ComponentType, type ReactNode, type FormEvent } from "react";
import React from "react";
import { AdminShell } from "../components/admin-shell";
import { Button } from "../components/button";
import { Feedback, LoadingState } from "../components/feedback";
import { Input, Textarea } from "../components/form-field";
import { PageHeader } from "../components/page-header";
import { businessSettingsAdapter, settingsErrorMessage, validateBusinessSettings, type BusinessSettings, type BusinessSettingsAdapter } from "./business-settings";

type Values = { businessName: string; supportEmail: string; supportPhone: string; whatsappUrl: string; businessAddress: string };
type ShellComponent = ComponentType<{ children: ReactNode }>;
const empty: Values = { businessName: "", supportEmail: "", supportPhone: "", whatsappUrl: "", businessAddress: "" };

export function BusinessSettingsPage({ adapter = businessSettingsAdapter, Shell = AdminShell }: { adapter?: BusinessSettingsAdapter; Shell?: ShellComponent }) {
  const [values, setValues] = useState<Values>(empty);
  const [version, setVersion] = useState<number | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [validation, setValidation] = useState("");
  const [success, setSuccess] = useState("");
  const [conflict, setConflict] = useState(false);
  const [reloadAttempt, setReloadAttempt] = useState(0);

  const load = useCallback(async () => {
    setLoading(true); setError(""); setSuccess(""); setConflict(false);
    try {
      const record = await adapter.get();
      setLoaded(true);
      setInitialized(Boolean(record));
      setValues(record ? toValues(record) : empty);
      setVersion(record?.version ?? null);
    } catch { setError("Business settings could not be loaded. Try again."); }
    finally { setLoading(false); }
  }, [adapter, reloadAttempt]);
  useEffect(() => { void load(); }, [load]);

  function change<K extends keyof Values>(key: K, value: Values[K]) {
    setValues((current) => ({ ...current, [key]: value })); setValidation(""); setSuccess("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || loading) return;
    const issue = validateBusinessSettings(values);
    if (issue) { setValidation(issue); return; }
    setSaving(true); setError(""); setSuccess(""); setConflict(false);
    try {
      const saved = await adapter.save({ expectedVersion: version, businessName: values.businessName.trim(), supportEmail: blankToNull(values.supportEmail), supportPhone: blankToNull(values.supportPhone), whatsappUrl: blankToNull(values.whatsappUrl), businessAddress: blankToNull(values.businessAddress) });
      setValues(toValues(saved)); setVersion(saved.version); setInitialized(true); setSuccess("Business settings saved.");
    } catch (reason) {
      setError(settingsErrorMessage(reason));
      setConflict(reason instanceof Error && "status" in reason && reason.status === 409);
    } finally { setSaving(false); }
  }

  return <Shell>
    <PageHeader eyebrow="Store" title="Business settings" description="Manage the name and support details customers see on Auray." />
    {loading && <LoadingState label="Loading business settings" />}
    {!loading && error && <Feedback title="Settings need attention" action={<>{conflict && <Button variant="secondary" onClick={() => setReloadAttempt((count) => count + 1)}>Reload latest values</Button>}{!conflict && <Button variant="quiet" onClick={() => setReloadAttempt((count) => count + 1)}>Try again</Button>}</>}>{error}</Feedback>}
    {!loading && loaded && <form className="grid max-w-2xl gap-5" onSubmit={(event) => void submit(event)} aria-label="Business settings">
      {success && <p role="status" className="m-0 border border-border p-3 text-small">{success}</p>}
      {validation && <p role="alert" className="m-0 border border-danger p-3 text-small">{validation}</p>}
      {!initialized && <p className="m-0 text-small text-text-muted">Set up the customer-facing business details for the first time.</p>}
      <Input id="business-name" label="Business display name" required maxLength={200} value={values.businessName} onChange={(event) => change("businessName", event.target.value)} />
      <Input id="support-email" label="Customer support email" type="email" maxLength={320} value={values.supportEmail} onChange={(event) => change("supportEmail", event.target.value)} />
      <Input id="support-phone" label="Support phone" type="tel" hint="Use international format, for example +2348012345678." maxLength={16} value={values.supportPhone} onChange={(event) => change("supportPhone", event.target.value)} />
      <Input id="whatsapp-url" label="WhatsApp support URL" type="url" hint="Use a wa.me or api.whatsapp.com/send link." maxLength={2048} value={values.whatsappUrl} onChange={(event) => change("whatsappUrl", event.target.value)} />
      <Textarea id="business-address" label="Business address" maxLength={500} value={values.businessAddress} onChange={(event) => change("businessAddress", event.target.value)} />
      <p className="m-0 text-caption text-text-muted">The support email is a customer contact and does not change the transactional email sender.</p>
      <div><Button type="submit" disabled={saving || loading || conflict}>{saving ? "Saving…" : "Save settings"}</Button></div>
    </form>}
  </Shell>;
}

function toValues(record: BusinessSettings): Values { return { businessName: record.businessName, supportEmail: record.supportEmail ?? "", supportPhone: record.supportPhone ?? "", whatsappUrl: record.whatsappUrl ?? "", businessAddress: record.businessAddress ?? "" }; }
function blankToNull(value: string) { return value.trim() || null; }
