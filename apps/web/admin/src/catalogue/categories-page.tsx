"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AdminShell } from "../components/admin-shell";
import { Badge, EmptyState, Feedback, LoadingState, PreviewStatus } from "../components/feedback";
import { SelectField, TextField, TextareaField } from "../components/form-field";
import { Button, IconButton } from "../components/button";
import { DataTable } from "../components/data-table";
import { PageHeader } from "../components/page-header";
import { Plus, Pencil, X } from "lucide-react";
import { Dialog } from "../components/dialog";
import { CatalogueError, userMessage } from "./errors";
import { useCatalogueAdapter } from "./use-catalogue-adapter";
import { toSlug, validateCategory } from "./validation";
import type { FieldErrors } from "./validation";
import type { Category, CategoryInput } from "./types";
import { descendantCategoryIds } from "./category-hierarchy";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { hasDraftChanges } from "./form-save";
import { SubmissionLock } from "./form-save";

type Draft = { name: string; slug: string; description: string; parentId: string; sortOrder: string; isActive: boolean };
const blankDraft = (): Draft => ({ name: "", slug: "", description: "", parentId: "", sortOrder: "0", isActive: true });

export function CategoriesPage() {
  const { adapter, error: adapterError, isLoading: adapterLoading, retry: retryAdapter, isMock } = useCatalogueAdapter();
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selected, setSelected] = useState<Category | null>(null);
  const [notice, setNotice] = useState("");
  const requestId = useRef(0);

  const load = useCallback(async () => {
    if (!adapter) return;
    const currentRequest = ++requestId.current;
    setLoading(true); setError(null);
    try {
      const result = await adapter.listCategories();
      if (currentRequest === requestId.current) setCategories(result);
    } catch (reason) {
      if (currentRequest === requestId.current) setError(reason);
    } finally { if (currentRequest === requestId.current) setLoading(false); }
  }, [adapter]);
  useEffect(() => { void load(); return () => { requestId.current += 1; }; }, [load]);

  function openCreate() { setSelected(null); setDialogOpen(true); setNotice(""); }
  function openEdit(category: Category) { setSelected(category); setDialogOpen(true); setNotice(""); }
  function onSaved(category: Category) {
    setCategories((current) => {
      const exists = current.some((item) => item.id === category.id);
      return exists ? current.map((item) => item.id === category.id ? category : item) : [...current, category];
    });
    setNotice(`${category.name} saved.`);
    setDialogOpen(false);
  }

  return <AdminShell>
    {isMock && <PreviewStatus />}
    <PageHeader eyebrow="Catalogue" title="Categories" description="Organise products into clear groups." actions={<Button onClick={openCreate}><Plus aria-hidden="true" size={16} />New category</Button>} />
    {adapterError !== null && <Feedback title="Catalogue couldn't be loaded" action={<Button variant="quiet" onClick={retryAdapter}>Try again</Button>}>Your catalogue has not been changed.</Feedback>}
    {notice && <Feedback tone="success" title="Category saved">{notice}</Feedback>}
    {error !== null && <Feedback title="Categories couldn't be loaded" action={<Button variant="quiet" onClick={() => void load()}>Try again</Button>}>{userMessage(error)}</Feedback>}
    {adapterLoading || (adapter && loading) ? <LoadingState label="Loading categories" /> : adapterError !== null ? null : error !== null ? null : categories.length === 0 ? <EmptyState title="No categories yet" action={<Button variant="quiet" onClick={openCreate}>Create a category</Button>}>Create a category before adding products.</EmptyState> : <DataTable caption="Catalogue categories">
        <thead className="max-md:sr-only"><tr><th className="pb-3 pr-3 eyebrow text-text-muted" scope="col">Category</th><th className="pb-3 pr-3 eyebrow text-text-muted" scope="col">Parent</th><th className="pb-3 pr-3 eyebrow text-text-muted" scope="col">Sort order</th><th className="pb-3 pr-3 eyebrow text-text-muted" scope="col">Availability</th><th className="pb-3 eyebrow text-text-muted" scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{[...categories].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map((category) => <tr className="block border-b border-border py-3 md:table-row" key={category.id}>
          <td data-label="Category" className="block min-w-0 py-1.5 md:table-cell md:h-[52px] md:pr-3 md:py-2"><span className="block min-w-0 break-words text-small [overflow-wrap:anywhere]">{category.name}</span><span className="block break-words text-caption text-text-muted [overflow-wrap:anywhere]">/{category.slug}</span>{category.description && <span className="block break-words text-caption text-text-muted [overflow-wrap:anywhere]">{category.description}</span>}</td>
          <td data-label="Parent" className="grid min-w-0 w-full grid-cols-[minmax(6rem,34%)_1fr] items-start gap-3 py-1.5 text-body before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:h-[52px] md:w-auto md:py-2 md:before:content-none"><span className="min-w-0 break-words [overflow-wrap:anywhere]">{category.parentId ? categories.find((item) => item.id === category.parentId)?.name ?? "Unavailable" : "—"}</span></td>
          <td data-label="Sort order" className="grid w-full grid-cols-[minmax(6rem,34%)_1fr] items-start gap-3 py-1.5 text-body before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:h-[52px] md:w-auto md:py-2 md:before:content-none">{category.sortOrder}</td>
          <td data-label="Availability" className="grid w-full grid-cols-[minmax(6rem,34%)_1fr] items-start gap-3 py-1.5 text-body before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:h-[52px] md:w-auto md:py-2 md:before:content-none"><Badge tone={category.isActive ? "success" : "neutral"}>{category.isActive ? "Active" : "Inactive"}</Badge></td>
          <td data-label="Actions" className="flex items-center gap-2 py-1.5 before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:justify-end md:before:content-none"><Button variant="quiet" className="px-2" onClick={() => openEdit(category)}><Pencil aria-hidden="true" size={15} />Edit</Button></td>
        </tr>)}</tbody>
    </DataTable>}
    {adapter && <CategoryDialog open={dialogOpen} category={selected} categories={categories} adapter={adapter} onClose={() => setDialogOpen(false)} onSaved={onSaved} />}
  </AdminShell>;
}

export function CategoryDialog({ open, category, categories, adapter, onClose, onSaved }: {
  open: boolean;
  category: Category | null;
  categories: Category[];
  adapter: NonNullable<ReturnType<typeof useCatalogueAdapter>["adapter"]>;
  onClose: () => void;
  onSaved: (category: Category) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Draft>(blankDraft);
  const [initialDraft, setInitialDraft] = useState<Draft>(blankDraft);
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<FieldErrors<keyof CategoryInput>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [discardConfirmationOpen, setDiscardConfirmationOpen] = useState(false);
  const saveLock = useRef(new SubmissionLock());
  const dirty = hasDraftChanges(draft, initialDraft);
  const descendants = category ? descendantCategoryIds(categories, category.id) : new Set<string>();

  useEffect(() => {
    if (open) {
      const item = category;
      const nextDraft = item ? { name: item.name, slug: item.slug, description: item.description ?? "", parentId: item.parentId ?? "", sortOrder: String(item.sortOrder), isActive: item.isActive } : blankDraft();
      setDraft(nextDraft);
      setInitialDraft(nextDraft);
      setSlugTouched(Boolean(item));
      setErrors({}); setError(""); setDiscardConfirmationOpen(false);
      requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("#category-name")?.focus());
    }
  }, [open, category]);

  function requestClose() {
    if (saving) return;
    if (dirty) setDiscardConfirmationOpen(true);
    else onClose();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sortOrder = Number(draft.sortOrder);
    const input: CategoryInput = { name: draft.name, slug: draft.slug, description: draft.description || null, parentId: draft.parentId || null, sortOrder, isActive: draft.isActive };
    const nextErrors = validateCategory(input);
    if (!/^-?\d+$/.test(draft.sortOrder)) nextErrors.sortOrder = "Enter a whole number.";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    if (!saveLock.current.tryAcquire()) return;
    setSaving(true); setError("");
    try {
      const categorySaved = category ? await adapter.updateCategory(category.id, input) : await adapter.createCategory(input);
      onSaved(categorySaved);
    } catch (reason) {
      setError(userMessage(reason));
      if (reason instanceof CatalogueError && reason.status === 409) setErrors((current) => ({ ...current, slug: "This slug is already in use." }));
    } finally { saveLock.current.release(); setSaving(false); }
  }

  return <Dialog className="max-h-[min(90vh,53rem)] w-[min(35rem,calc(100vw-2rem))]" ref={ref} open={open} labelledBy="category-dialog-title" cancelDisabled={saving} onCancel={requestClose}>
    <div className="flex items-start justify-between border-b border-border pb-4"><div><p className="m-0 eyebrow text-text-muted">Catalogue</p><h2 id="category-dialog-title" className="mt-1 mb-0 font-display text-title font-normal">{category ? "Edit category" : "New category"}</h2></div><IconButton label="Close category form" onClick={requestClose} disabled={saving}><X aria-hidden="true" size={17} /></IconButton></div>
    {error && <Feedback title="Category was not saved">{error}</Feedback>}
    <form className="grid gap-4 pt-4" onSubmit={(event) => void save(event)} noValidate>
      <fieldset disabled={saving} className="contents">
      <TextField id="category-name" label="Name" required maxLength={160} autoFocus value={draft.name} onChange={(event) => {
        const name = event.target.value;
        setDraft((current) => ({ ...current, name, ...(!slugTouched ? { slug: toSlug(name) } : {}) }));
        setErrors((current) => ({ ...current, name: undefined, ...(!slugTouched ? { slug: undefined } : {}) }));
      }} error={errors.name} />
      <TextField id="category-slug" label="Slug" required maxLength={160} value={draft.slug} onChange={(event) => { setSlugTouched(true); setDraft({ ...draft, slug: event.target.value }); setErrors((current) => ({ ...current, slug: undefined })); }} error={errors.slug} hint="Lowercase letters, numbers and single hyphens." />
      <TextareaField id="category-description" label="Description" rows={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
      <SelectField id="category-parent" label="Parent category" value={draft.parentId} error={errors.parentId} onChange={(event) => setDraft({ ...draft, parentId: event.target.value })}>
        <option value="">No parent</option>{categories.filter((item) => item.id !== category?.id && !descendants.has(item.id)).map((item) => <option key={item.id} value={item.id}>{item.name}{item.isActive ? "" : " (inactive)"}</option>)}
      </SelectField>
      <TextField id="category-sort-order" label="Sort order" type="number" step="1" value={draft.sortOrder} error={errors.sortOrder} onChange={(event) => setDraft({ ...draft, sortOrder: event.target.value })} />
      <label className="mt-3 flex min-h-11 items-center gap-3 text-body"><input className="h-5 w-5 accent-olive" type="checkbox" checked={draft.isActive} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} /><span>Category is active</span></label>
      <div className="mt-2 flex items-center gap-3 max-sm:flex-col max-sm:items-stretch"><Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save category"}</Button><Button variant="secondary" onClick={requestClose} disabled={saving}>Cancel</Button></div>
      </fieldset>
    </form>
    <ConfirmationDialog
      open={discardConfirmationOpen}
      title="Discard category changes?"
      description="Your unsaved category changes will be lost."
      confirmLabel="Discard changes"
      tone="danger"
      onCancel={() => setDiscardConfirmationOpen(false)}
      onConfirm={() => { setDiscardConfirmationOpen(false); onClose(); }}
    />
  </Dialog>;
}
