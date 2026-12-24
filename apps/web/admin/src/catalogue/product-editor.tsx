"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, Image as ImageIcon, Package, Pencil, Save } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import type { Category, Product, ProductInput, ProductMedia, ProductStatus, Variant } from "./types";
import { validateProduct, toSlug } from "./validation";
import type { FieldErrors } from "./validation";
import { userMessage } from "./errors";
import { useCatalogueAdapter } from "./use-catalogue-adapter";
import { attemptSave, hasDraftChanges, SubmissionLock } from "./form-save";
import { AdminShell } from "../components/admin-shell";
import { Badge, EmptyState, Feedback, LoadingState } from "../components/feedback";
import { SelectField, TextField, TextareaField } from "../components/form-field";
import { Button } from "../components/button";
import { PageHeader } from "../components/page-header";
import { VariantsEditor } from "./variants-editor";
import { ProductMediaEditor } from "./product-media-editor";
import { productStatusTransitions, statusConfirmation } from "./status-confirmation";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { Dialog } from "../components/dialog";
import { shouldConfirmUnsavedNavigation } from "./navigation-guard";
import { koboToNgn } from "./money";

type EditorRouter = Pick<ReturnType<typeof useRouter>, "push" | "replace">;
type CatalogueState = ReturnType<typeof useCatalogueAdapter>;
type ShellComponent = ComponentType<{ children: ReactNode }>;
type Section = "details" | "images" | "variants";
const steps = ["Product details", "Product images", "Variants & pricing", "Review & publish"] as const;

export function ProductEditorPage({ productId, guided = false }: { productId?: string; guided?: boolean }) {
  const router = useRouter();
  const catalogue = useCatalogueAdapter();
  return <ProductEditorPageView productId={productId} guided={guided} router={router} catalogue={catalogue} />;
}

export function ProductEditorPageView({ productId, guided = false, router, catalogue, Shell = AdminShell }: {
  productId?: string;
  guided?: boolean;
  router: EditorRouter;
  catalogue: CatalogueState;
  Shell?: ShellComponent;
}) {
  const { adapter, error: adapterError, isLoading: adapterLoading, retry: retryAdapter } = catalogue;
  const [createdProductId, setCreatedProductId] = useState<string | null>(null);
  const activeProductId = productId ?? createdProductId;
  const isNew = activeProductId === null;
  const [setupFinished, setSetupFinished] = useState(false);
  const isWizard = (productId === undefined || guided) && !setupFinished;
  const [step, setStep] = useState(guided ? 1 : 0);
  const [section, setSection] = useState<Section>("details");
  const [categories, setCategories] = useState<Category[]>([]);
  const [product, setProduct] = useState<Product | null>(null);
  const [input, setInput] = useState<ProductInput>({ categoryId: "", slug: "", name: "", description: "" });
  const [initialInput, setInitialInput] = useState<ProductInput>({ categoryId: "", slug: "", name: "", description: "" });
  const [slugTouched, setSlugTouched] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [loading, setLoading] = useState(!isNew);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<ProductStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof ProductInput>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mediaDirty, setMediaDirty] = useState(false);
  const [variantDirty, setVariantDirty] = useState(false);
  const [pendingStep, setPendingStep] = useState<number | null>(null);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [reviewMedia, setReviewMedia] = useState<ProductMedia[]>([]);
  const [reviewVariants, setReviewVariants] = useState<Variant[]>([]);
  const requestId = useRef(0);
  const reviewRequestId = useRef(0);
  const saveLock = useRef(new SubmissionLock());
  const statusLock = useRef(new SubmissionLock());
  const currentHref = useRef("");
  const currentHistoryState = useRef<unknown>(null);
  const dirty = hasDraftChanges(input, initialInput) || mediaDirty || variantDirty;
  const assignableCategories = categories.filter((item) => item.parentId !== null && categories.some((parent) => parent.id === item.parentId && parent.parentId === null));
  const existingCategory = product ? categories.find((item) => item.id === product.categoryId) : undefined;
  const hasLegacyAssignment = Boolean(existingCategory && !assignableCategories.some((item) => item.id === existingCategory.id));

  const load = useCallback(async () => {
    if (!adapter) return;
    const currentRequest = ++requestId.current;
    setLoading(true); setLoadError(null);
    try {
      const categoryRows = await adapter.listCategories();
      if (currentRequest !== requestId.current) return;
      setCategories(categoryRows);
      if (activeProductId) {
        const item = await adapter.getProduct(activeProductId);
        if (currentRequest !== requestId.current) return;
        setProduct(item);
        const nextInput = { categoryId: item.categoryId, slug: item.slug, name: item.name, description: item.description ?? "" };
        setInput(nextInput); setInitialInput(nextInput);
      }
    } catch (reason) { if (currentRequest === requestId.current) setLoadError(reason); }
    finally { if (currentRequest === requestId.current) setLoading(false); }
  }, [adapter, activeProductId]);
  useEffect(() => { if (adapter) void load(); return () => { requestId.current += 1; }; }, [adapter, load]);

  useEffect(() => {
    currentHref.current = window.location.href;
    currentHistoryState.current = window.history.state;
    if (!dirty) return;
    const protectUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const protectInternalNavigation = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const destination = new URL(anchor.href, window.location.href);
      if (!shouldConfirmUnsavedNavigation(true, window.location.href, destination.href)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      setPendingHref(`${destination.pathname}${destination.search}${destination.hash}`);
    };
    const protectHistoryNavigation = (event: PopStateEvent) => {
      const destination = new URL(window.location.href);
      const current = new URL(currentHref.current || window.location.href);
      if (!shouldConfirmUnsavedNavigation(true, current.href, destination.href)) return;
      event.stopImmediatePropagation();
      window.history.pushState(currentHistoryState.current, "", current.href);
      setPendingHref(`${destination.pathname}${destination.search}${destination.hash}`);
    };
    window.addEventListener("beforeunload", protectUnload);
    document.addEventListener("click", protectInternalNavigation, true);
    window.addEventListener("popstate", protectHistoryNavigation, true);
    return () => {
      window.removeEventListener("beforeunload", protectUnload);
      document.removeEventListener("click", protectInternalNavigation, true);
      window.removeEventListener("popstate", protectHistoryNavigation, true);
    };
  }, [dirty]);

  const loadReview = useCallback(async () => {
    if (!adapter || !activeProductId) return;
    const currentRequest = ++reviewRequestId.current;
    setReviewLoading(true); setReviewError("");
    try {
      const [media, variants] = await Promise.all([adapter.listProductMedia(activeProductId), adapter.listVariants(activeProductId)]);
      if (currentRequest !== reviewRequestId.current) return;
      setReviewMedia([...media].sort((a, b) => a.position - b.position)); setReviewVariants(variants);
    } catch (reason) { if (currentRequest === reviewRequestId.current) setReviewError(userMessage(reason)); }
    finally { if (currentRequest === reviewRequestId.current) setReviewLoading(false); }
  }, [adapter, activeProductId]);
  useEffect(() => { if (step === 3 && activeProductId) void loadReview(); }, [step, activeProductId, loadReview]);

  function update<K extends keyof ProductInput>(key: K, value: ProductInput[K]) {
    setInput((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => ({ ...current, [key]: undefined }));
    setError(""); setNotice("");
  }

  useEffect(() => () => { reviewRequestId.current += 1; }, []);

  async function save(event: FormEvent<HTMLFormElement>, continueWorkflow = false) {
    event.preventDefault();
    if (!adapter) return;
    const nextErrors = validateProduct(input, categories, product?.categoryId);
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      if (nextErrors.slug) {
        setAdvancedOpen(true);
        requestAnimationFrame(() => document.getElementById("product-slug")?.focus());
      } else {
        document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
      }
      return;
    }
    if (!saveLock.current.tryAcquire()) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const attempt = await attemptSave(input, (draft) => {
        const payload: ProductInput = { ...draft, name: draft.name.trim(), slug: draft.slug.trim(), description: draft.description?.trim() || null };
        return isNew ? adapter.createProduct(payload) : adapter.updateProduct(activeProductId!, payload);
      });
      if (!attempt.ok) setError(userMessage(attempt.error));
      else {
        const savedInput = { categoryId: attempt.result.categoryId, slug: attempt.result.slug, name: attempt.result.name, description: attempt.result.description ?? "" };
        setProduct(attempt.result); setInput(savedInput); setInitialInput(savedInput);
        if (isNew) {
          setCreatedProductId(attempt.result.id);
          router.replace(`/products/${attempt.result.id}?setup=1`);
          if (continueWorkflow) setStep(1);
        } else if (continueWorkflow) setStep(1);
        else setNotice("Product details saved.");
      }
    } finally { saveLock.current.release(); setSaving(false); }
  }

  async function changeStatus(status: ProductStatus) {
    if (!adapter || !product || !statusLock.current.tryAcquire()) return;
    setChangingStatus(true); setError(""); setNotice(""); setStatusError("");
    try {
      const updated = await adapter.setProductStatus(product.id, status);
      setProduct(updated); setNotice(`Product is now ${updated.status}.`); setPendingStatus(null);
    } catch (reason) { setStatusError(userMessage(reason)); }
    finally { statusLock.current.release(); setChangingStatus(false); }
  }
  function requestStatusChange() {
    if (!product || changingStatus) return;
    const status = productStatusTransitions[product.status];
    if (statusConfirmation(status, product.name)) { setStatusError(""); setPendingStatus(status); }
    else void changeStatus(status);
  }
  function goToStep(next: number) {
    if (next === step) return;
    if (dirty) { setPendingStep(next); return; }
    setStep(next);
  }
  function openSection(next: Section) {
    if (next === section) return;
    if (dirty) { setPendingStep(next === "details" ? -2 : next === "images" ? -3 : -4); return; }
    setSection(next);
  }

  const detailsForm = <form className="max-w-narrow" onSubmit={(event) => void save(event, isWizard)} noValidate>
    <fieldset disabled={saving} className="contents">
      {categories.length === 0 ? <Feedback title="Add a category first" action={<Link className="underline" href="/categories">Manage categories</Link>}>Create a primary category, then add a subcategory for its products.</Feedback> : assignableCategories.length === 0 && !hasLegacyAssignment ? <Feedback title="Add a subcategory first" action={<Link className="underline" href="/categories">Manage categories</Link>}>Products are assigned to subcategories. Primary categories group their subcategories.</Feedback> : <div className="grid gap-5">
        <TextField id="product-name" label="Product name" required maxLength={240} value={input.name} onChange={(event) => {
          const name = event.target.value;
          setInput((current) => ({ ...current, name, ...(!slugTouched ? { slug: toSlug(name) } : {}) }));
          setFieldErrors((current) => ({ ...current, name: undefined, ...(!slugTouched ? { slug: undefined } : {}) }));
        }} error={fieldErrors.name} />
        <SelectField id="product-category" label="Category" required value={input.categoryId} onChange={(event) => update("categoryId", event.target.value)} error={fieldErrors.categoryId}>
          <option value="">Choose a subcategory</option>{hasLegacyAssignment && existingCategory && <option value={existingCategory.id}>{existingCategory.name} (existing assignment)</option>}{assignableCategories.map((item) => { const parent = categories.find((candidate) => candidate.id === item.parentId); return <option key={item.id} value={item.id}>{parent ? `${parent.name} / ` : ""}{item.name}{item.isActive ? "" : " (inactive)"}</option>; })}
        </SelectField>
        {hasLegacyAssignment && <p className="-mt-3 mb-0 text-caption text-text-muted">This product keeps its existing category. Choose a valid subcategory only when you are ready to change it.</p>}
        <TextareaField id="product-description" label="Description" rows={6} value={input.description ?? ""} onChange={(event) => update("description", event.target.value)} />
        <div className="border-t border-border pt-4">
          <Button type="button" variant="quiet" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((open) => !open)}>{advancedOpen ? "Hide" : "Show"} advanced settings</Button>
          {advancedOpen && <div className="mt-4 max-w-lg"><TextField id="product-slug" label="Product URL" required maxLength={180} hint="Lowercase letters, numbers and single hyphens." value={input.slug} onChange={(event) => { setSlugTouched(true); update("slug", event.target.value); }} error={fieldErrors.slug} /></div>}
        </div>
      </div>}
    </fieldset>
    <div className="sticky bottom-0 z-10 mt-8 flex items-center justify-end gap-4 border-t border-border bg-surface/95 py-4 backdrop-blur max-sm:flex-col max-sm:items-stretch">
      {!isNew && !isWizard && <Button type="submit" variant="secondary" disabled={saving}>{saving ? "Saving…" : <><Save size={15} aria-hidden="true" />Save details</>}</Button>}
      <Button type="submit" className="min-h-12 px-7" disabled={saving || (assignableCategories.length === 0 && !hasLegacyAssignment)}>{saving ? "Saving…" : isWizard ? <>Save &amp; continue<ArrowRight size={15} aria-hidden="true" /></> : "Save changes"}</Button>
    </div>
  </form>;

  return <Shell>
    <div className="mb-3"><Link className="inline-flex min-h-11 items-center gap-2 text-caption text-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/products"><ArrowLeft aria-hidden="true" size={15} />Products</Link></div>
    <PageHeader eyebrow="Catalogue / Products" title={isNew ? "New product" : product?.name ?? "Edit product"} description={isNew ? "Add a product to your catalogue." : "Manage the details, images and options for this product."} actions={product ? <div className="flex flex-wrap items-center gap-3"><Badge tone={product.status === "published" ? "success" : "neutral"}>{product.status}</Badge><Button variant={product.status === "draft" ? "primary" : "secondary"} onClick={requestStatusChange} disabled={changingStatus || saving || dirty}>{changingStatus ? "Updating…" : productStatusTransitions[product.status] === "published" ? "Publish product" : productStatusTransitions[product.status] === "archived" ? "Archive product" : "Return to draft"}<ArrowRight aria-hidden="true" size={15} /></Button></div> : undefined} />
    {adapterLoading || (adapter && loading) ? <LoadingState label="Loading product details" /> : adapterError !== null ? <Feedback title="Catalogue tools could not start" action={<button className="underline" type="button" onClick={retryAdapter}>Try again</button>}>The catalogue editor could not be loaded. Your data has not been changed.</Feedback> : loadError ? <Feedback title="Product could not be loaded" action={<button className="underline" type="button" onClick={() => void load()}>Try again</button>}>{userMessage(loadError)}</Feedback> : !isNew && !product ? <EmptyState title="Product not found"><Link className="underline" href="/products">Return to products</Link></EmptyState> : <>
      {error && <Feedback title="Product was not saved">{error}</Feedback>}
      {statusError && !pendingStatus && <Feedback title="Status was not changed">{statusError}</Feedback>}
      {notice && <Feedback tone="success" title={notice.startsWith("Product is now") ? "Product status updated" : "Product updated"}>{notice}</Feedback>}
      {isWizard ? <>
        <nav aria-label="Product setup progress" className="mb-8 mt-5 overflow-x-auto border-b border-border">
          <ol className="m-0 grid min-w-[38rem] grid-cols-4 list-none p-0">
            {steps.map((label, index) => <li key={label}><button type="button" onClick={() => index < step && goToStep(index)} aria-current={step === index ? "step" : undefined} className={`flex min-h-14 w-full items-center gap-2 border-b-2 px-2 text-left text-caption focus-visible:outline-2 focus-visible:outline-text ${step === index ? "border-action text-text" : index < step ? "border-border text-text" : "border-transparent text-text-muted"}`}><span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full border ${index < step ? "border-action bg-action text-text-inverse" : "border-border-strong"}`}>{index < step ? <Check size={14} aria-hidden="true" /> : index + 1}</span><span>{label}</span></button></li>)}
          </ol>
        </nav>
        {step === 0 && <section aria-labelledby="details-heading"><h2 id="details-heading" className="mb-5 font-display text-title font-normal">Product details</h2>{detailsForm}</section>}
        {step === 1 && product && adapter && <section aria-labelledby="images-heading"><div className="mb-5 flex items-end justify-between gap-3"><div><p className="m-0 eyebrow text-text-muted">Step 2 of 4</p><h2 id="images-heading" className="mt-1 font-display text-title font-normal">Product images</h2></div><Button type="button" variant="quiet" onClick={() => void loadReview()}>Refresh review</Button></div><ProductMediaEditor adapter={adapter} productId={product.id} onDirtyChange={setMediaDirty} /><div className="mt-7 flex justify-between border-t border-border pt-5"><Button variant="secondary" onClick={() => goToStep(0)}>Back</Button><Button onClick={() => goToStep(2)}>Continue to variants<ArrowRight size={15} aria-hidden="true" /></Button></div></section>}
        {step === 2 && product && adapter && <section><p className="m-0 eyebrow text-text-muted">Step 3 of 4</p><VariantsEditor adapter={adapter} product={product} onDirtyChange={setVariantDirty} /><div className="mt-6 flex justify-between border-t border-border pt-5"><Button variant="secondary" onClick={() => goToStep(1)}>Back to images</Button><Button onClick={() => goToStep(3)}>Review product<ArrowRight size={15} aria-hidden="true" /></Button></div></section>}
        {step === 3 && product && <section aria-labelledby="review-heading"><p className="m-0 eyebrow text-text-muted">Step 4 of 4</p><h2 id="review-heading" className="mt-1 mb-5 font-display text-title font-normal">Review &amp; publish</h2><ReviewSummary product={product} categories={categories} media={reviewMedia} variants={reviewVariants} loading={reviewLoading} error={reviewError} retry={() => void loadReview()} onEdit={(target) => goToStep(target === "details" ? 0 : target === "images" ? 1 : 2)} />
          <div className="mt-7 flex flex-wrap justify-between gap-3 border-t border-border pt-5"><Button variant="secondary" onClick={() => goToStep(2)}>Back to variants</Button><div className="flex flex-wrap gap-3">{product.status === "published" ? <><Link className="inline-flex min-h-11 items-center border border-border-strong px-4 text-small underline" href="/products">Back to Products</Link><Button onClick={() => { setSetupFinished(true); router.replace(`/products/${product.id}`); }}>Continue managing product</Button></> : <><Link className="inline-flex min-h-11 items-center border border-border-strong px-4 text-small underline" href="/products">{product.status === "archived" ? "Back to Products" : "Save as draft"}</Link><Button disabled={changingStatus || reviewLoading} onClick={requestStatusChange}>{changingStatus ? product.status === "archived" ? "Returning to draft…" : "Publishing…" : product.status === "archived" ? "Return to draft" : "Publish product"}<ArrowRight size={15} aria-hidden="true" /></Button></>}</div></div>
        </section>}
      </> : product && adapter && <>
        <nav aria-label="Product sections" className="mb-7 mt-5 flex flex-wrap gap-2 border-b border-border">
          {([ ["details", "Product details", Pencil], ["images", "Images", ImageIcon], ["variants", "Variants & pricing", Package] ] as const).map(([key, label, Icon]) => <button key={key} type="button" aria-current={section === key ? "page" : undefined} onClick={() => openSection(key)} className={`inline-flex min-h-12 items-center gap-2 border-b-2 px-3 text-small focus-visible:outline-2 focus-visible:outline-text ${section === key ? "border-action text-text" : "border-transparent text-text-muted"}`}><Icon size={15} aria-hidden="true" />{label}</button>)}
        </nav>
        {section === "details" && <section aria-labelledby="details-heading"><h2 id="details-heading" className="mb-5 font-display text-title font-normal">Product details</h2>{detailsForm}</section>}
        {section === "images" && <ProductMediaEditor adapter={adapter} productId={product.id} onDirtyChange={setMediaDirty} />}
        {section === "variants" && <VariantsEditor adapter={adapter} product={product} onDirtyChange={setVariantDirty} />}
        <p className="mt-8 border-t border-border py-5 text-caption text-text-muted">{product.status === "published" ? "Changes to this product are saved to the published catalogue." : product.status === "draft" ? "This draft is private until you publish it." : "This archived product is hidden from the storefront."}</p>
      </>}
    </>}
    {pendingStatus && product && (() => {
      const confirmation = statusConfirmation(pendingStatus, product.name)!;
      return <ConfirmationDialog open title={confirmation.title} description={confirmation.description} confirmLabel={confirmation.confirmLabel} tone={confirmation.tone} pending={changingStatus} onCancel={() => { setPendingStatus(null); setStatusError(""); }} onConfirm={() => void changeStatus(pendingStatus)}>{statusError && <Feedback title="Status was not changed">{statusError}</Feedback>}</ConfirmationDialog>;
    })()}
    <Dialog open={pendingStep !== null || pendingHref !== null} labelledBy="unsaved-product-title" cancelDisabled={saving} onCancel={() => { setPendingStep(null); setPendingHref(null); }}>
      <h2 id="unsaved-product-title" className="m-0 font-display text-title font-normal">Leave without saving?</h2><p className="text-small text-text-muted">Your pending product, image, or variant changes may be lost.</p><div className="mt-6 flex justify-end gap-3"><Button variant="secondary" onClick={() => { setPendingStep(null); setPendingHref(null); }}>Keep editing</Button><Button variant="danger" disabled={saving} onClick={() => { const next = pendingStep; const href = pendingHref; setPendingStep(null); setPendingHref(null); setInput(initialInput); setSlugTouched(false); setFieldErrors({}); setError(""); setMediaDirty(false); setVariantDirty(false); if (href) router.push(href); else if (next === -2 && section !== "details") setSection("details"); else if (next === -3 && section !== "images") setSection("images"); else if (next === -4 && section !== "variants") setSection("variants"); else if (next !== null && next >= 0 && next !== step) setStep(next); }}>Leave</Button></div>
    </Dialog>
  </Shell>;
}

function ReviewSummary({ product, categories, media, variants, loading, error, retry, onEdit }: {
  product: Product; categories: Category[]; media: ProductMedia[]; variants: Variant[]; loading: boolean; error: string; retry: () => void; onEdit: (section: "details" | "images" | "variants") => void;
}) {
  const category = categories.find((item) => item.id === product.categoryId);
  const parent = category?.parentId ? categories.find((item) => item.id === category.parentId) : undefined;
  const active = variants.filter((variant) => variant.isActive);
  const prices = active.map((variant) => Number(variant.priceKobo));
  const range = prices.length ? prices.length === 1 || Math.min(...prices) === Math.max(...prices) ? koboToNgn(String(Math.min(...prices))) : `${koboToNgn(String(Math.min(...prices)))} – ${koboToNgn(String(Math.max(...prices)))}` : "No active prices";
  const totalStock = active.reduce((sum, variant) => sum + variant.onHand, 0);
  const sections: { title: string; target: "details" | "images" | "variants"; complete: boolean; children: ReactNode }[] = [
    { title: "Product details", target: "details", complete: Boolean(product.name && product.categoryId), children: <><p>{product.name}</p><p>{parent ? `${parent.name} / ` : ""}{category?.name ?? "Category unavailable"}</p><p>{product.description || "No description added"}</p></> },
    { title: "Images", target: "images", complete: media.some((item) => item.storageState === "ready"), children: <><p>{media.filter((item) => item.storageState === "ready").length} image(s)</p>{media[0]?.storageState === "ready" && <Image src={media[0].url} alt={media[0].altText} width={112} height={149} unoptimized className="mt-2 aspect-[3/4] w-28 object-cover" />}</> },
    { title: "Variants & pricing", target: "variants", complete: active.length > 0, children: <><p>{variants.length} configured, {active.length} available</p><p>{range}</p><p>{totalStock} on hand across active variants</p></> },
  ];
  if (loading) return <LoadingState label="Loading saved product information" />;
  return <div className="grid gap-4">{error && <Feedback title="Review information could not be refreshed" action={<Button variant="quiet" onClick={retry}>Try again</Button>}>{error}</Feedback>}{sections.map((item) => <article key={item.title} className="grid gap-3 border-b border-border py-4 sm:grid-cols-[1fr_auto] sm:items-start"><div><div className="flex items-center gap-3"><h3 className="m-0 font-display text-title font-normal">{item.title}</h3><Badge tone={item.complete ? "success" : "warning"}>{item.complete ? "Ready" : "Needs attention"}</Badge></div><div className="mt-2 text-small text-text-muted">{item.children}</div></div><Button variant="quiet" onClick={() => onEdit(item.target)}>Edit</Button></article>)}<p className="m-0 text-caption text-text-muted">Current status: {product.status}. Missing images or unavailable stock are shown as reminders. The existing publication rules still apply.</p></div>;
}
