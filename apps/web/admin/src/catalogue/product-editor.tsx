"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Save } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import type { Category, Product, ProductInput, ProductStatus } from "./types";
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
import { shouldConfirmUnsavedNavigation } from "./navigation-guard";


type EditorRouter = Pick<ReturnType<typeof useRouter>, "push" | "replace">;
type CatalogueState = ReturnType<typeof useCatalogueAdapter>;
type ShellComponent = ComponentType<{ children: ReactNode }>;

export function ProductEditorPage({ productId }: { productId?: string }) {
  const router = useRouter();
  const catalogue = useCatalogueAdapter();
  return <ProductEditorPageView productId={productId} router={router} catalogue={catalogue} />;
}

export function ProductEditorPageView({
  productId,
  router,
  catalogue,
  Shell = AdminShell,
}: {
  productId?: string;
  router: EditorRouter;
  catalogue: CatalogueState;
  Shell?: ShellComponent;
}) {
  const { adapter, error: adapterError, isLoading: adapterLoading, retry: retryAdapter } = catalogue;
  const isNew = productId === undefined;
  const [categories, setCategories] = useState<Category[]>([]);
  const [product, setProduct] = useState<Product | null>(null);
  const [input, setInput] = useState<ProductInput>({ categoryId: "", slug: "", name: "", description: "" });
  const [initialInput, setInitialInput] = useState<ProductInput>({ categoryId: "", slug: "", name: "", description: "" });
  const [slugTouched, setSlugTouched] = useState(false);
  const [loading, setLoading] = useState(!isNew);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<ProductStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<keyof ProductInput>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const dirty = hasDraftChanges(input, initialInput);
  const requestId = useRef(0);
  const saveLock = useRef(new SubmissionLock());
  const statusLock = useRef(new SubmissionLock());
  const currentHref = useRef("");
  const currentHistoryState = useRef<unknown>(null);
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
      if (productId) {
        const item = await adapter.getProduct(productId);
        if (currentRequest !== requestId.current) return;
        setProduct(item);
        const nextInput = { categoryId: item.categoryId, slug: item.slug, name: item.name, description: item.description ?? "" };
        setInput(nextInput);
        setInitialInput(nextInput);
      }
    } catch (reason) { if (currentRequest === requestId.current) setLoadError(reason); }
    finally { if (currentRequest === requestId.current) setLoading(false); }
  }, [adapter, productId]);
  useEffect(() => {
    if (adapter) void load();
    return () => { requestId.current += 1; };
  }, [adapter, load]);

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
      event.preventDefault();
      event.stopImmediatePropagation();
      setPendingHref(`${destination.pathname}${destination.search}${destination.hash}`);
    };
    const protectHistoryNavigation = (event: PopStateEvent) => {
      const destination = new URL(window.location.href);
      const current = new URL(currentHref.current || window.location.href);
      if (!shouldConfirmUnsavedNavigation(true, current.href, destination.href)) return;
      event.stopImmediatePropagation();
      const target = `${destination.pathname}${destination.search}${destination.hash}`;
      window.history.pushState(currentHistoryState.current, "", current.href);
      setPendingHref(target);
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

  function update<K extends keyof ProductInput>(key: K, value: ProductInput[K]) {
    setInput((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => ({ ...current, [key]: undefined }));
    setError(""); setNotice("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!adapter) return;
    const nextErrors = validateProduct(input, categories, product?.categoryId);
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
      return;
    }
    if (!saveLock.current.tryAcquire()) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const attempt = await attemptSave(input, (draft) => {
        const payload: ProductInput = { ...draft, name: draft.name.trim(), slug: draft.slug.trim(), description: draft.description?.trim() || null };
        return isNew ? adapter.createProduct(payload) : adapter.updateProduct(productId!, payload);
      });
      if (!attempt.ok) setError(userMessage(attempt.error));
      else {
        const savedInput = {
          categoryId: attempt.result.categoryId,
          slug: attempt.result.slug,
          name: attempt.result.name,
          description: attempt.result.description ?? "",
        };
        setProduct(attempt.result);
        setInput(savedInput);
        setInitialInput(savedInput);
        if (isNew) router.replace(`/products/${attempt.result.id}`);
        else setNotice("Product details saved.");
      }
    } finally {
      saveLock.current.release();
      setSaving(false);
    }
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

  return <Shell>
    <div className="mb-3"><Link className="inline-flex min-h-11 items-center gap-2 text-caption text-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/products"><ArrowLeft aria-hidden="true" size={15} />Products</Link></div>
    <PageHeader eyebrow="Catalogue / Products" title={isNew ? "New product" : product?.name ?? "Edit product"} description={isNew ? "Add a product to your catalogue." : "Update product details, variants and visibility."} actions={product ? <Button variant="secondary" onClick={requestStatusChange} disabled={changingStatus || saving || dirty}>{changingStatus ? "Updating…" : productStatusTransitions[product.status] === "published" ? "Publish product" : productStatusTransitions[product.status] === "archived" ? "Archive product" : "Return to draft"}<ArrowRight aria-hidden="true" size={15} /></Button> : undefined} />
    {adapterLoading || (adapter && loading) ? <LoadingState label="Loading product details" /> : adapterError !== null ? <Feedback title="Catalogue tools could not start" action={<button className="inline-flex min-h-11 items-center px-2 text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" type="button" onClick={retryAdapter}>Try again</button>}>The catalogue editor could not be loaded. Your data has not been changed.</Feedback> : loadError ? <Feedback title="Product could not be loaded" action={<button className="inline-flex min-h-11 items-center px-2 text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" type="button" onClick={() => void load()}>Try again</button>}>{userMessage(loadError)}</Feedback> : !isNew && !product ? <EmptyState title="Product not found"><Link className="inline-flex min-h-11 items-center text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/products">Return to products</Link></EmptyState> : <>
      {error && <Feedback title="Product was not saved">{error}</Feedback>}
      {notice && <Feedback tone="success" title="Product updated">{notice}</Feedback>}
      <form className="max-w-narrow" onSubmit={(event) => void save(event)} noValidate>
        <fieldset disabled={saving} className="contents">
        <section className="border-b border-border py-7" aria-labelledby="details-heading">
          <div className="mb-5 flex items-start justify-between"><div><p className="m-0 eyebrow text-text-muted">Product information</p><h2 id="details-heading" className="mt-1 mb-0 font-display text-title font-normal">Details</h2></div></div>
          {categories.length === 0 ? <Feedback title="Add a category first" action={<Link className="inline-flex min-h-11 items-center text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/categories">Manage categories</Link>}>Create a primary category, then add a subcategory for its products.</Feedback> : assignableCategories.length === 0 && !hasLegacyAssignment ? <Feedback title="Add a subcategory first" action={<Link className="inline-flex min-h-11 items-center text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:text-text" href="/categories">Manage categories</Link>}>Products are assigned to subcategories. Primary categories group products and show all of their subcategories together.</Feedback> : <div className="grid grid-cols-1 gap-5">
            <SelectField id="product-category" label="Category" required value={input.categoryId} onChange={(event) => update("categoryId", event.target.value)} error={fieldErrors.categoryId}>
              <option value="">Choose a subcategory</option>{hasLegacyAssignment && existingCategory && <option value={existingCategory.id}>{existingCategory.name} (existing assignment)</option>}{assignableCategories.map((item) => { const parent = categories.find((candidate) => candidate.id === item.parentId); return <option key={item.id} value={item.id}>{parent ? `${parent.name} / ` : ""}{item.name}{item.isActive ? "" : " (inactive)"}</option>; })}
            </SelectField>
            <p className="-mt-3 mb-0 text-caption text-text-muted">{hasLegacyAssignment ? "This product keeps its existing legacy category assignment while you edit. Choose a valid subcategory only when you are ready to change it. It will not be moved automatically." : "Products belong to a subcategory. Selecting a primary category on the storefront includes products from all its subcategories."}</p>
            <TextField id="product-name" label="Name" required maxLength={240} value={input.name} onChange={(event) => {
              const name = event.target.value;
              setInput((current) => ({ ...current, name, ...(!slugTouched ? { slug: toSlug(name) } : {}) }));
              setFieldErrors((current) => ({ ...current, name: undefined, ...(!slugTouched ? { slug: undefined } : {}) }));
            }} error={fieldErrors.name} />
            <TextField id="product-slug" label="Slug" required maxLength={180} hint="Lowercase letters, numbers and single hyphens." value={input.slug} onChange={(event) => { setSlugTouched(true); update("slug", event.target.value); }} error={fieldErrors.slug} />
            <TextareaField id="product-description" label="Description" rows={5} value={input.description ?? ""} onChange={(event) => update("description", event.target.value)} />
          </div>}
        </section>
        </fieldset>
        <div className="sticky bottom-0 z-10 mt-6 flex items-center justify-end gap-4 border-t border-border bg-surface/95 py-4 backdrop-blur max-sm:flex-col max-sm:items-stretch">
          <Link className="inline-flex min-h-12 items-center justify-center px-4 text-small text-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/products">Cancel</Link>
          <Button className="min-h-12 px-8" type="submit" disabled={saving || (assignableCategories.length === 0 && !hasLegacyAssignment)}>{saving ? "Saving…" : <><Save aria-hidden="true" size={15} />{isNew ? "Create product" : "Save changes"}</>}</Button>
        </div>
      </form>
      <section className="border-b border-border py-7" aria-labelledby="media-heading">
        <div className="mb-5"><p className="m-0 eyebrow text-text-muted">Product assets</p><h2 id="media-heading" className="mt-1 mb-0 font-display text-title font-normal">Media</h2></div>
        {product && adapter
          ? <ProductMediaEditor adapter={adapter} productId={product.id} />
          : <p className="m-0 text-small text-text-muted">Save product details first, then add product images.</p>}
      </section>
      {product && adapter && <VariantsEditor adapter={adapter} product={product} />}
      <section className="border-b border-border py-7" aria-labelledby="visibility-heading">
        <div className="mb-5 flex items-start justify-between"><div><p className="m-0 eyebrow text-text-muted">Catalogue visibility</p><h2 id="visibility-heading" className="mt-1 mb-0 font-display text-title font-normal">Status</h2></div></div>
        {product ? <div className="flex items-center gap-4 py-3"><Badge tone={product.status === "published" ? "success" : "neutral"}>{product.status}</Badge><p className="m-0 text-small text-text-muted">{product.status === "draft" ? "This product is not visible in the storefront." : product.status === "published" ? "This product is currently published." : "This product is archived and not visible in the storefront."}</p></div> : <p className="text-caption text-text-muted">New products start as drafts. You can publish after reviewing the details.</p>}
      </section>
    </>}
    {pendingStatus && product && (() => {
      const confirmation = statusConfirmation(pendingStatus, product.name)!;
      return <ConfirmationDialog
        open
        title={confirmation.title}
        description={confirmation.description}
        confirmLabel={confirmation.confirmLabel}
        tone={confirmation.tone}
        pending={changingStatus}
        onCancel={() => { setPendingStatus(null); setStatusError(""); }}
        onConfirm={() => void changeStatus(pendingStatus)}
      >
        {statusError && <Feedback title="Status was not changed">{statusError}</Feedback>}
      </ConfirmationDialog>;
    })()}
    <ConfirmationDialog
      open={pendingHref !== null}
      title="Discard product changes?"
      description="Your unsaved product details will be lost if you leave this page."
      confirmLabel="Discard changes"
      tone="danger"
      onCancel={() => setPendingHref(null)}
      onConfirm={() => {
        const destination = pendingHref;
        setPendingHref(null);
        if (destination) router.push(destination);
      }}
    />
  </Shell>;
}
