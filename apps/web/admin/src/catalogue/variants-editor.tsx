"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { CatalogueAdapter } from "./adapter";
import { userMessage } from "./errors";
import { koboToNgnInput, ngnToKobo } from "./money";
import { validateVariant } from "./validation";
import type { FieldErrors } from "./validation";
import type { Variant, VariantInput } from "./types";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { TextField } from "../components/form-field";
import { Button } from "../components/button";
import { SubmissionLock } from "./form-save";

type VariantDraft = { sku: string; size: string; color: string; colorCode: string; price: string; isActive: boolean };
const blankDraft = (): VariantDraft => ({ sku: "", size: "", color: "", colorCode: "", price: "", isActive: true });

export function VariantsEditor({ adapter, productId }: { adapter: CatalogueAdapter; productId: string }) {
  const [variants, setVariants] = useState<Variant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<VariantDraft>(blankDraft);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof VariantInput>>({});
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const requestId = useRef(0);
  const addLock = useRef(new SubmissionLock());
  const addFormRef = useRef<HTMLFormElement>(null);

  const load = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await adapter.listVariants(productId);
      if (currentRequest === requestId.current) setVariants(result);
    } catch (reason) {
      if (currentRequest === requestId.current) setError(reason);
    } finally { if (currentRequest === requestId.current) setLoading(false); }
  }, [adapter, productId]);
  useEffect(() => { void load(); return () => { requestId.current += 1; }; }, [load]);

  async function addVariant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const priceKobo = ngnToKobo(draft.price);
    const input: VariantInput = { sku: draft.sku, size: draft.size, color: draft.color, colorCode: draft.colorCode || null, priceKobo: priceKobo ?? -1 };
    const errors = validateVariant(input);
    if (priceKobo === null) errors.priceKobo = "Enter an NGN amount with up to two decimal places.";
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      requestAnimationFrame(() => addFormRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    if (!addLock.current.tryAcquire()) return;
    setAdding(true); setSaveError(""); setNotice("");
    try {
      const saved = await adapter.createVariant(productId, input);
      setVariants((current) => [...current, saved].sort((a, b) => a.sku.localeCompare(b.sku)));
      setDraft(blankDraft());
      setFieldErrors({});
      setNotice("Variant added. New variants start with no stock.");
    } catch (reason) { setSaveError(userMessage(reason)); }
    finally { addLock.current.release(); setAdding(false); }
  }

  return <section className="border-b border-border py-7" id="variants" aria-labelledby="variants-heading">
    <div className="mb-5 flex items-start justify-between"><div><p className="m-0 eyebrow text-text-muted">Product configuration</p><h2 id="variants-heading" className="mt-1 mb-0 font-display text-title font-normal">Variants</h2><p className="mt-1 mb-0 text-small text-text-muted">Set size, colour, SKU and NGN price for each purchasable option.</p></div></div>
    <p className="text-caption text-text-muted">Stock is read-only here. New variants start at zero stock; full stock management is tracked separately.</p>
    {notice && <Feedback tone="success" title="Variant saved">{notice}</Feedback>}
    {saveError && <Feedback title="Variant could not be saved">{saveError}</Feedback>}
    {error !== null && <Feedback title="Variants could not be loaded" action={<Button type="button" variant="quiet" onClick={() => void load()}>Try again</Button>}>{userMessage(error)}</Feedback>}
    {loading ? <LoadingState label="Loading variants" /> : !error && <>
      {variants.length === 0 ? <p className="py-3 text-caption text-text-muted">No variants yet. Add the first size and colour option below.</p> : <div className="grid gap-5">{variants.map((variant) => <VariantRow key={variant.id} adapter={adapter} variant={variant} onSaved={(saved) => setVariants((current) => current.map((item) => item.id === saved.id ? saved : item))} />)}</div>}
      <form ref={addFormRef} className="mt-5 border-t border-border py-5" onSubmit={(event) => void addVariant(event)} noValidate>
        <fieldset disabled={adding} className="contents">
        <h3 className="mt-0 mb-4 font-display text-title font-normal">Add a variant</h3>
        <div className="mb-5 grid grid-cols-3 gap-4 max-md:grid-cols-2 max-sm:grid-cols-1">
          <TextField id="new-variant-sku" label="SKU" value={draft.sku} onChange={(event) => setDraft({ ...draft, sku: event.target.value })} error={fieldErrors.sku} required />
          <TextField id="new-variant-size" label="Size" value={draft.size} onChange={(event) => setDraft({ ...draft, size: event.target.value })} error={fieldErrors.size} required />
          <TextField id="new-variant-color" label="Colour" value={draft.color} onChange={(event) => setDraft({ ...draft, color: event.target.value })} error={fieldErrors.color} required />
          <TextField id="new-variant-color-code" label="Colour code" value={draft.colorCode} onChange={(event) => setDraft({ ...draft, colorCode: event.target.value })} error={fieldErrors.colorCode} placeholder="#AABBCC" hint="Optional. A label is still shown to customers." />
          <TextField id="new-variant-price" label="Price (NGN)" inputMode="decimal" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} error={fieldErrors.priceKobo} required placeholder="0.00" />
        </div>
        <Button type="submit" disabled={adding}>{adding ? "Adding…" : "Add variant"}</Button>
        </fieldset>
      </form>
    </>}
  </section>;
}

export function VariantRow({ adapter, variant, onSaved }: { adapter: CatalogueAdapter; variant: Variant; onSaved: (variant: Variant) => void }) {
  const [draft, setDraft] = useState<VariantDraft>(() => ({ sku: variant.sku, size: variant.size, color: variant.color, colorCode: variant.colorCode ?? "", price: koboToNgnInput(variant.priceKobo), isActive: variant.isActive }));
  const [errors, setErrors] = useState<FieldErrors<keyof VariantInput>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const saveLock = useRef(new SubmissionLock());
  const formRef = useRef<HTMLFormElement>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const priceKobo = ngnToKobo(draft.price);
    const input: VariantInput = { sku: draft.sku, size: draft.size, color: draft.color, colorCode: draft.colorCode || null, priceKobo: priceKobo ?? -1 };
    const nextErrors = validateVariant(input);
    if (priceKobo === null) nextErrors.priceKobo = "Enter an NGN amount with up to two decimal places.";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    if (!saveLock.current.tryAcquire()) return;
    setSaving(true); setError(""); setSaved("");
    try {
      const updated = await adapter.updateVariant(variant.id, { ...input, isActive: draft.isActive });
      onSaved(updated);
      setSaved("Saved");
    } catch (reason) { setError(userMessage(reason)); }
    finally { saveLock.current.release(); setSaving(false); }
  }

  return <form ref={formRef} className="border-t border-border py-5" onSubmit={(event) => void save(event)} noValidate aria-label={`Edit variant ${variant.sku}`}>
    <fieldset disabled={saving} className="contents">
    <div className="mb-4 flex items-center justify-between"><div><p className="m-0 eyebrow text-text-muted">Variant</p><strong className="text-small font-normal">{variant.sku}</strong></div><Badge tone={draft.isActive ? "success" : "neutral"}>{draft.isActive ? "Active" : "Inactive"}</Badge></div>
    <div className="grid grid-cols-3 gap-4 max-md:grid-cols-2 max-sm:grid-cols-1">
      <TextField id={`sku-${variant.id}`} label="SKU" value={draft.sku} onChange={(event) => setDraft({ ...draft, sku: event.target.value })} error={errors.sku} required />
      <TextField id={`size-${variant.id}`} label="Size" value={draft.size} onChange={(event) => setDraft({ ...draft, size: event.target.value })} error={errors.size} required />
      <TextField id={`color-${variant.id}`} label="Colour" value={draft.color} onChange={(event) => setDraft({ ...draft, color: event.target.value })} error={errors.color} required />
      <TextField id={`color-code-${variant.id}`} label="Colour code" value={draft.colorCode} onChange={(event) => setDraft({ ...draft, colorCode: event.target.value })} error={errors.colorCode} />
      <TextField id={`price-${variant.id}`} label="Price (NGN)" inputMode="decimal" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} error={errors.priceKobo} required />
      <div className="grid min-w-0 content-start gap-1"><span className="text-caption text-text-muted">Stock on hand</span><output className="flex min-h-12 items-center border-b border-border px-3 py-2">{variant.onHand}</output><span className="text-caption text-text-muted">Managed in the stock workflow.</span></div>
    </div>
    <label className="mt-3 flex min-h-11 items-center gap-3 text-body"><input className="h-5 w-5 accent-olive" type="checkbox" checked={draft.isActive} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} /><span>Variant is available for sale</span></label>
    <div className="mt-4 flex items-center gap-4"><Button variant="secondary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save variant"}</Button>{saved && <span className="text-caption text-success" role="status">{saved}</span>}</div>
    </fieldset>
    {error && <Feedback title="Variant was not saved">{error}</Feedback>}
  </form>;
}
