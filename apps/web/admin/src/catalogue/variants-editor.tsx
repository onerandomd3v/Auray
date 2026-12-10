"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { CatalogueAdapter } from "./adapter";
import { isConflictError, userMessage } from "./errors";
import { koboToNgnInput, ngnToKobo } from "./money";
import { validateOnHand } from "./inventory-validation";
import { validateVariant } from "./validation";
import type { FieldErrors } from "./validation";
import type { Variant, VariantInput } from "./types";
import type { Product } from "./types";
import { suggestVariantSku } from "./sku";
import { Badge, Feedback, LoadingState } from "../components/feedback";
import { TextField } from "../components/form-field";
import { Button } from "../components/button";
import { SubmissionLock } from "./form-save";

type VariantDraft = { sku: string; size: string; color: string; colorCode: string; price: string; isActive: boolean };
const blankDraft = (): VariantDraft => ({ sku: "", size: "", color: "", colorCode: "", price: "", isActive: true });

export function VariantsEditor({ adapter, product }: { adapter: CatalogueAdapter; product: Product }) {
  const productId = product.id;
  const [variants, setVariants] = useState<Variant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [newVariantOpen, setNewVariantOpen] = useState(false);
  const [draft, setDraft] = useState<VariantDraft>(blankDraft);
  const skuManuallyEdited = useRef(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof VariantInput>>({});
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const requestId = useRef(0);
  const inventoryRefreshRequestId = useRef(0);
  const inventoryVersions = useRef(new Map<string, number>());
  const inventoryCollectionVersion = useRef(0);
  const addLock = useRef(new SubmissionLock());
  const addFormRef = useRef<HTMLFormElement>(null);

  const load = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await adapter.listVariants(productId);
      if (currentRequest === requestId.current) {
        setVariants(result);
        if (result.length === 0) setNewVariantOpen(true);
      }
    } catch (reason) {
      if (currentRequest === requestId.current) setError(reason);
    } finally { if (currentRequest === requestId.current) setLoading(false); }
  }, [adapter, productId]);
  useEffect(() => { void load(); return () => { requestId.current += 1; }; }, [load]);
  const refreshInventory = useCallback(async () => {
    const currentRequest = ++inventoryRefreshRequestId.current;
    const versions = new Map(inventoryVersions.current);
    const collectionVersion = inventoryCollectionVersion.current;
    const refreshed = await adapter.listVariants(productId);
    if (currentRequest !== inventoryRefreshRequestId.current) return refreshed;
    setVariants((current) => {
      const currentById = new Map(current.map((item) => [item.id, item]));
      const merged = refreshed.map((item) => {
        const previous = currentById.get(item.id);
        return previous && (inventoryVersions.current.get(item.id) ?? 0) !== (versions.get(item.id) ?? 0)
          ? previous
          : item;
      });
      if (inventoryCollectionVersion.current !== collectionVersion) {
        const refreshedIds = new Set(merged.map((item) => item.id));
        merged.push(...current.filter((item) => !refreshedIds.has(item.id)));
      }
      return merged;
    });
    return refreshed;
  }, [adapter, productId]);

  function saveRow(saved: Variant, preserveOnHand = false) {
    inventoryVersions.current.set(saved.id, (inventoryVersions.current.get(saved.id) ?? 0) + 1);
    setVariants((current) => current.map((item) => item.id === saved.id ? { ...saved, onHand: preserveOnHand ? item.onHand : saved.onHand } : item));
  }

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
      inventoryCollectionVersion.current += 1;
      setVariants((current) => [...current, saved].sort((a, b) => a.sku.localeCompare(b.sku)));
      setDraft(blankDraft());
      skuManuallyEdited.current = false;
      setFieldErrors({});
      setNewVariantOpen(false);
      setNotice("Variant added. New variants start with no stock.");
      requestAnimationFrame(() => document.getElementById("add-variant-trigger")?.focus());
    } catch (reason) { setSaveError(userMessage(reason)); }
    finally { addLock.current.release(); setAdding(false); }
  }

  return <section className="border-b border-border py-7" id="variants" aria-labelledby="variants-heading">
    <div className="mb-5 flex items-start justify-between"><div><p className="m-0 eyebrow text-text-muted">Product configuration</p><h2 id="variants-heading" className="mt-1 mb-0 font-display text-title font-normal">Variants</h2><p className="mt-1 mb-0 text-small text-text-muted">Set size, colour, SKU and NGN price for each purchasable option.</p></div></div>
    {notice && <Feedback tone="success" title="Variant saved">{notice}</Feedback>}
    {saveError && <Feedback title="Variant could not be saved">{saveError}</Feedback>}
    {error !== null && <Feedback title="Variants could not be loaded" action={<Button type="button" variant="quiet" onClick={() => void load()}>Try again</Button>}>{userMessage(error)}</Feedback>}
    {loading ? <LoadingState label="Loading variants" /> : !error && <>
      {variants.length === 0 ? <p className="py-3 text-caption text-text-muted">No variants yet. Add the first size and colour option below.</p> : <section className="grid gap-3" aria-label="Saved variants">{variants.map((variant) => <VariantRow key={variant.id} adapter={adapter} variant={variant} onSaved={saveRow} refreshInventory={refreshInventory} refreshUpdatesParent />)}</section>}
      <div className="mt-5 border-t border-border py-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h3 id="new-variant-heading" className="m-0 font-display text-title font-normal">{variants.length === 0 ? "Add a variant" : "Add another variant"}</h3>
          {newVariantOpen
            ? <Button variant="quiet" type="button" disabled={adding} onClick={() => {
              setNewVariantOpen(false);
              requestAnimationFrame(() => document.getElementById("add-variant-trigger")?.focus());
            }}>Cancel</Button>
            : <Button id="add-variant-trigger" type="button" onClick={() => {
              setNewVariantOpen(true);
              requestAnimationFrame(() => document.getElementById("new-variant-sku")?.focus());
            }}>Add variant</Button>}
        </div>
      {newVariantOpen && <form ref={addFormRef} onSubmit={(event) => void addVariant(event)} noValidate aria-labelledby="new-variant-heading">
        <fieldset disabled={adding} className="contents">
        <div className="mb-5 grid grid-cols-3 gap-4 max-md:grid-cols-2 max-sm:grid-cols-1">
          <TextField id="new-variant-sku" label="SKU" value={draft.sku} onChange={(event) => { skuManuallyEdited.current = true; setDraft({ ...draft, sku: event.target.value }); }} error={fieldErrors.sku} required />
          <TextField id="new-variant-size" label="Size" value={draft.size} onChange={(event) => {
            const size = event.target.value;
            setDraft((current) => ({ ...current, size, ...(!skuManuallyEdited.current && current.color ? { sku: suggestVariantSku(product.slug, size, current.color, variants.map((variant) => variant.sku)) } : {}) }));
          }} error={fieldErrors.size} required />
          <TextField id="new-variant-color" label="Colour" value={draft.color} onChange={(event) => {
            const color = event.target.value;
            setDraft((current) => ({ ...current, color, ...(!skuManuallyEdited.current && current.size ? { sku: suggestVariantSku(product.slug, current.size, color, variants.map((variant) => variant.sku)) } : {}) }));
          }} error={fieldErrors.color} required />
          <TextField id="new-variant-color-code" label="Colour code" value={draft.colorCode} onChange={(event) => setDraft({ ...draft, colorCode: event.target.value })} error={fieldErrors.colorCode} placeholder="#AABBCC" hint="Optional. A label is still shown to customers." />
          <TextField id="new-variant-price" label="Price (NGN)" inputMode="decimal" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} error={fieldErrors.priceKobo} required placeholder="0.00" />
        </div>
        <Button type="submit" disabled={adding}>{adding ? "Adding…" : "Add variant"}</Button>
        </fieldset>
      </form>}
      </div>
    </>}
  </section>;
}

export function VariantRow({ adapter, variant, onSaved, refreshInventory = async () => undefined, refreshUpdatesParent = false }: { adapter: CatalogueAdapter; variant: Variant; onSaved: (variant: Variant, preserveOnHand?: boolean) => void; refreshInventory?: () => Promise<Variant[] | undefined>; refreshUpdatesParent?: boolean }) {
  const [draft, setDraft] = useState<VariantDraft>(() => ({ sku: variant.sku, size: variant.size, color: variant.color, colorCode: variant.colorCode ?? "", price: koboToNgnInput(variant.priceKobo), isActive: variant.isActive }));
  const [errors, setErrors] = useState<FieldErrors<keyof VariantInput>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [stockDraft, setStockDraft] = useState(String(variant.onHand));
  const [stockValidationError, setStockValidationError] = useState("");
  const [stockError, setStockError] = useState("");
  const [stockNotice, setStockNotice] = useState("");
  const [savingStock, setSavingStock] = useState(false);
  const [refreshingStock, setRefreshingStock] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const rowLock = useRef(new SubmissionLock());
  const formRef = useRef<HTMLFormElement>(null);
  const onHandRef = useRef(variant.onHand);

  useEffect(() => {
    const previousOnHand = onHandRef.current;
    onHandRef.current = variant.onHand;
    if (previousOnHand !== variant.onHand) {
      setStockDraft((current) => current === String(previousOnHand) ? String(variant.onHand) : current);
    }
  }, [variant.onHand]);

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
    if (!rowLock.current.tryAcquire()) return;
    setSaving(true); setError(""); setSaved("");
    try {
      const updated = await adapter.updateVariant(variant.id, { ...input, isActive: draft.isActive });
      onSaved(updated, true);
      setSaved("Saved");
    } catch (reason) { setError(userMessage(reason)); }
    finally { rowLock.current.release(); setSaving(false); }
  }

  async function refreshStock(alreadyLocked = false) {
    if (!alreadyLocked && !rowLock.current.tryAcquire()) return;
    setRefreshingStock(true);
    try {
      const refreshed = await refreshInventory();
      const current = refreshed?.find((item) => item.id === variant.id);
      if (current) {
        if (!refreshUpdatesParent) onSaved(current);
        setStockNotice("Inventory refreshed. Review the current on-hand count before saving again.");
        setStockError("");
      } else {
        setStockError("The stock changed, but the current on-hand quantity could not be confirmed. Try refreshing inventory again.");
      }
    } catch {
      setStockError("Inventory could not be refreshed. Your entered quantity is retained. Try again before saving.");
    } finally {
      if (!alreadyLocked) rowLock.current.release();
      setRefreshingStock(false);
    }
  }

  async function saveStock() {
    const validated = validateOnHand(stockDraft);
    if ("error" in validated) {
      setStockValidationError(validated.error);
      requestAnimationFrame(() => document.getElementById(`stock-${variant.id}`)?.focus());
      return;
    }
    setStockValidationError("");
    if (!rowLock.current.tryAcquire()) return;
    setSavingStock(true);
    setStockError("");
    setStockNotice("");
    try {
      const updated = await adapter.updateVariant(variant.id, { onHand: validated.value });
      onSaved(updated);
      setStockDraft(String(updated.onHand));
      setStockNotice("Stock saved.");
    } catch (reason) {
      if (isConflictError(reason)) {
        setStockError("This stock change conflicts with active reservations. Inventory is being refreshed. Review the current on-hand count before retrying.");
        await refreshStock(true);
      } else {
        setStockError(userMessage(reason));
      }
    } finally {
      rowLock.current.release();
      setSavingStock(false);
    }
  }

  const stockDirty = stockDraft !== String(variant.onHand);

  const priceSummary = koboToNgnInput(variant.priceKobo);

  return <article className="min-w-0 border border-border bg-surface-raised">
      <button id={`variant-trigger-${variant.id}`} type="button" aria-expanded={expanded} aria-controls={`variant-panel-${variant.id}`} onClick={() => setExpanded((current) => !current)} className="flex min-h-14 w-full cursor-pointer flex-wrap items-center gap-x-4 gap-y-2 bg-transparent p-4 text-left text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
        <span aria-hidden="true" className={`inline-flex h-6 w-6 shrink-0 items-center justify-center border border-border-strong text-small transition-transform ${expanded ? "rotate-180" : ""}`}>⌄</span>
        <span className="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3 lg:grid-cols-6">
          <span className="min-w-0 break-words"><span className="sr-only">SKU: </span><strong>{variant.sku}</strong></span>
          <span className="min-w-0 break-words text-small">Size: {variant.size}</span>
          <span className="min-w-0 break-words text-small">Colour: {variant.color}</span>
          <span className="min-w-0 break-words text-small">Price: NGN {priceSummary}</span>
          <span className="min-w-0 break-words text-small">Stock: {variant.onHand}</span>
          <span className="min-w-0"><Badge tone={variant.isActive ? "success" : "neutral"}>{variant.isActive ? "Active" : "Inactive"}</Badge></span>
        </span>
        <span className="sr-only">Edit variant {variant.sku} and manage stock</span>
      </button>
      {expanded && <div id={`variant-panel-${variant.id}`} role="region" aria-labelledby={`variant-trigger-${variant.id}`} className="border-t border-border p-4">
    <form ref={formRef} onSubmit={(event) => void save(event)} noValidate aria-label={`Edit variant ${variant.sku}`}>
    <fieldset disabled={saving || savingStock || refreshingStock} className="contents">
    <div className="mb-4 flex items-center justify-between"><div><p className="m-0 eyebrow text-text-muted">Variant</p><strong className="text-small font-normal">{variant.sku}</strong></div><Badge tone={draft.isActive ? "success" : "neutral"}>{draft.isActive ? "Active" : "Inactive"}</Badge></div>
    <div className="grid grid-cols-3 gap-4 max-md:grid-cols-2 max-sm:grid-cols-1">
      <TextField id={`sku-${variant.id}`} label="SKU" value={draft.sku} onChange={(event) => setDraft({ ...draft, sku: event.target.value })} error={errors.sku} required />
      <TextField id={`size-${variant.id}`} label="Size" value={draft.size} onChange={(event) => setDraft({ ...draft, size: event.target.value })} error={errors.size} required />
      <TextField id={`color-${variant.id}`} label="Colour" value={draft.color} onChange={(event) => setDraft({ ...draft, color: event.target.value })} error={errors.color} required />
      <TextField id={`color-code-${variant.id}`} label="Colour code" value={draft.colorCode} onChange={(event) => setDraft({ ...draft, colorCode: event.target.value })} error={errors.colorCode} />
      <TextField id={`price-${variant.id}`} label="Price (NGN)" inputMode="decimal" value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} error={errors.priceKobo} required />
      <div className="grid min-w-0 content-start gap-1"><span className="text-caption text-text-muted">Authoritative stock on hand</span><output className="flex min-h-12 items-center border-b border-border px-3 py-2" aria-label={`Current stock on hand for ${variant.sku}`}>{variant.onHand}</output><span className="text-caption text-text-muted">Reserved and available counts are not shown.</span></div>
    </div>
    <label className="mt-3 flex min-h-11 items-center gap-3 text-body"><input className="h-5 w-5 accent-olive" type="checkbox" checked={draft.isActive} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} /><span>Variant is available for sale</span></label>
    <div className="mt-4 flex items-center gap-4"><Button variant="secondary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save variant"}</Button>{saved && <span className="text-caption text-success" role="status">{saved}</span>}</div>
    </fieldset>
    </form>
    <form onSubmit={(event) => { event.preventDefault(); void saveStock(); }} noValidate aria-label={`Stock quantity for ${variant.sku}`}>
    <section className="mt-5 border-t border-border pt-5" aria-label={`Stock management for ${variant.sku}`}>
      <h3 className="mt-0 mb-2 font-display text-title font-normal">Stock</h3>
      <p className="mt-0 mb-3 text-caption text-text-muted">Set the on-hand quantity. The server checks active reservations before saving.</p>
      <label className="grid max-w-xs min-w-0 gap-1 text-caption text-text" htmlFor={`stock-${variant.id}`}>On hand quantity</label>
      <input
        id={`stock-${variant.id}`}
        className="mt-1 min-h-12 w-full max-w-xs border border-border-strong bg-surface-raised px-3 py-2 text-body-lg text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text aria-[invalid=true]:border-danger disabled:bg-surface-sunken"
        type="number"
        inputMode="numeric"
        min={0}
        max={2_147_483_647}
        step={1}
        value={stockDraft}
        disabled={saving || savingStock || refreshingStock}
        aria-invalid={Boolean(stockValidationError)}
        aria-describedby={stockValidationError ? `stock-error-${variant.id}` : `stock-hint-${variant.id}`}
        onChange={(event) => { setStockDraft(event.target.value); setStockValidationError(""); setStockError(""); setStockNotice(""); }}
      />
      <p id={`stock-hint-${variant.id}`} className="mt-1 text-caption text-text-muted">Whole number from 0 to 2,147,483,647.</p>
      {stockValidationError && <p id={`stock-error-${variant.id}`} className="mt-1 text-caption text-danger" role="alert">{stockValidationError}</p>}
      {stockError && <Feedback title="Stock could not be saved" action={stockError.includes("refreshed") || stockError.includes("refresh") ? <Button type="button" variant="quiet" disabled={saving || savingStock || refreshingStock} onClick={() => void refreshStock()}>{refreshingStock ? "Refreshing…" : "Refresh inventory"}</Button> : undefined}>{stockError}</Feedback>}
      {stockNotice && <p className="mt-2 text-caption text-success" role="status">{stockNotice}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!stockDirty || saving || savingStock || refreshingStock}>{savingStock ? "Saving stock…" : "Save stock"}</Button>
        {stockDirty && <Button type="button" variant="secondary" disabled={saving || savingStock || refreshingStock} onClick={() => { setStockDraft(String(variant.onHand)); setStockValidationError(""); setStockError(""); setStockNotice(""); }}>Cancel</Button>}
      </div>
    </section>
    </form>
    {error && <Feedback title="Variant was not saved">{error}</Feedback>}
      </div>}
  </article>;
}
