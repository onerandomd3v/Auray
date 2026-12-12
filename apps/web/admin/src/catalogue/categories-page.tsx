"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { AdminShell } from "../components/admin-shell";
import { Badge, EmptyState, Feedback, LoadingState } from "../components/feedback";
import { SelectField, TextField, TextareaField, SearchInput } from "../components/form-field";
import { Button, IconButton } from "../components/button";
import { ActionMenu } from "../components/action-menu";
import { FilterSelect } from "../components/filter-select";
import { PageHeader } from "../components/page-header";
import { Plus, CircleDot, X, ArrowLeft } from "lucide-react";
import { Dialog } from "../components/dialog";
import { CatalogueError, userMessage } from "./errors";
import { useCatalogueAdapter } from "./use-catalogue-adapter";
import { toSlug, validateCategory } from "./validation";
import type { FieldErrors } from "./validation";
import type { Category, CategoryInput, Subcategory } from "./types";
import { descendantCategoryIds } from "./category-hierarchy";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { hasDraftChanges } from "./form-save";
import { SubmissionLock } from "./form-save";

type Draft = { name: string; slug: string; description: string; parentId: string; sortOrder: string; isActive: boolean };
const blankDraft = (): Draft => ({ name: "", slug: "", description: "", parentId: "", sortOrder: "0", isActive: true });

export interface CategoryTreeNode {
  category: Category;
  children: CategoryTreeNode[];
  subcategoryCount: number;
}

export function filterCategoryTree(categories: Category[], search: string, categoryFilter: string): CategoryTreeNode[] {
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const childrenByParent = new Map<string, Category[]>();
  const roots: Category[] = [];
  for (const category of categories) {
    if (category.parentId === null) roots.push(category);
    else childrenByParent.set(category.parentId, [...(childrenByParent.get(category.parentId) ?? []), category]);
  }
  const sort = (a: Category, b: Category) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
  const matchesSearch = (category: Category) => !normalizedSearch ||
    `${category.name} ${category.slug} ${category.description ?? ""}`.toLocaleLowerCase().includes(normalizedSearch);
  const matchesFilter = (category: Category) => {
    if (categoryFilter === "active") return category.isActive;
    if (categoryFilter === "inactive") return !category.isActive;
    if (categoryFilter === "primary") return category.parentId === null;
    if (categoryFilter === "subcategory") return category.parentId !== null;
    return true;
  };
  const visit = (category: Category, parentMatchesSearch: boolean, ancestors: ReadonlySet<string>): CategoryTreeNode | null => {
    if (ancestors.has(category.id)) return null;
    const ownSearchMatch = matchesSearch(category);
    const nextAncestors = new Set(ancestors).add(category.id);
    const directChildren = childrenByParent.get(category.id) ?? [];
    const children = (categoryFilter === "primary" ? [] : directChildren).sort(sort)
      .map((child) => visit(child, parentMatchesSearch || ownSearchMatch, nextAncestors))
      .filter((child): child is CategoryTreeNode => child !== null);
    const matchesCategoryType = categoryFilter !== "subcategory" || category.parentId !== null;
    if (matchesFilter(category) && matchesCategoryType && (!normalizedSearch || ownSearchMatch || parentMatchesSearch) || children.length > 0) {
      return { category, children, subcategoryCount: directChildren.length };
    }
    return null;
  };
  return [...roots].sort(sort)
    .map((category) => visit(category, false, new Set()))
    .filter((category): category is CategoryTreeNode => category !== null);
}

type ShellComponent = ComponentType<{ children: ReactNode }>;

export function CategoriesPage({ adapter: providedAdapter, Shell = AdminShell }: { adapter?: NonNullable<ReturnType<typeof useCatalogueAdapter>["adapter"]>; Shell?: ShellComponent } = {}) {
  const catalogue = useCatalogueAdapter();
  const adapter = providedAdapter ?? catalogue.adapter;
  const adapterError = providedAdapter ? null : catalogue.error;
  const adapterLoading = providedAdapter ? false : catalogue.isLoading;
  const retryAdapter = catalogue.retry;
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selected, setSelected] = useState<Category | null>(null);
  const [creationParentId, setCreationParentId] = useState<string | null>(null);
  const [pendingAvailabilityChange, setPendingAvailabilityChange] = useState<Category | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Category | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [savingAvailability, setSavingAvailability] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeRevision, setNoticeRevision] = useState(0);
  const [noticeTitle, setNoticeTitle] = useState("Category saved");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const requestId = useRef(0);
  const availabilityLock = useRef(new SubmissionLock());
  const deleteLock = useRef(new SubmissionLock());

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
  const visibleCategoryTree = useMemo(() => filterCategoryTree(categories, search, categoryFilter), [categories, search, categoryFilter]);

  function openCreate(parentId: string | null = null) { setSelected(null); setCreationParentId(parentId); setDialogOpen(true); setNotice(""); }
  function openEdit(category: Category) { setSelected(category); setCreationParentId(null); setDialogOpen(true); setNotice(""); }
  function requestAvailabilityChange(category: Category) { setAvailabilityError(""); setPendingAvailabilityChange(category); }
  async function changeAvailability() {
    const category = pendingAvailabilityChange;
    if (!adapter || !category || !availabilityLock.current.tryAcquire()) return;
    const isActive = !category.isActive;
    setSavingAvailability(true);
    setAvailabilityError("");
    try {
      const updated = await adapter.updateCategory(category.id, { isActive });
      setCategories((current) => current.map((item) => item.id === updated.id ? updated : item));
      setPendingAvailabilityChange(null);
      setNoticeTitle(isActive ? "Category activated" : "Category deactivated");
      setNotice(`${updated.name} ${isActive ? "activated" : "deactivated"}.`);
      setNoticeRevision((value) => value + 1);
    } catch (reason) {
      setAvailabilityError(userMessage(reason));
    } finally {
      availabilityLock.current.release();
      setSavingAvailability(false);
    }
  }
  async function deleteCategory() {
    const category = pendingDelete;
    if (!adapter || !adapter.deleteCategory || !category || !deleteLock.current.tryAcquire()) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await adapter.deleteCategory(category.id);
      setCategories((current) => current.filter((item) => item.id !== category.id));
      setPendingDelete(null);
      setNoticeTitle("Category deleted");
      setNotice(`${category.name} deleted.`);
      setNoticeRevision((value) => value + 1);
    } catch (reason) {
      setDeleteError(userMessage(reason));
    } finally {
      deleteLock.current.release();
      setDeleting(false);
    }
  }
  function onSaved(category: Category) {
    setCategories((current) => {
      const exists = current.some((item) => item.id === category.id);
      return exists ? current.map((item) => item.id === category.id ? category : item) : [...current, category];
    });
    setNoticeTitle("Category saved");
    setNotice(`${category.name} saved.`);
    setNoticeRevision((value) => value + 1);
    setDialogOpen(false);
  }

  return <Shell>
    <PageHeader eyebrow="Catalogue" title="Categories" description="Primary categories group subcategories. Products are assigned to subcategories." mobileActionsInline actions={<Button onClick={() => openCreate()} className="max-sm:hidden"><Plus aria-hidden="true" size={16} />New primary category</Button>} />
    {adapterError !== null && <Feedback title="Catalogue couldn't be loaded" action={<Button variant="quiet" onClick={retryAdapter}>Try again</Button>}>Your catalogue has not been changed.</Feedback>}
    {notice && <Feedback key={noticeRevision} tone="success" title={noticeTitle}>{notice}</Feedback>}
    {error !== null && <Feedback title="Categories couldn't be loaded" action={<Button variant="quiet" onClick={() => void load()}>Try again</Button>}>{userMessage(error)}</Feedback>}
    <div className="sticky top-[76px] z-20 -mx-5 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 border-b border-border bg-surface px-5 py-4 sm:max-lg:-mx-8 sm:max-lg:px-8 lg:static lg:z-auto lg:mx-0 lg:border-0 lg:px-0">
      <SearchInput id="category-search" label="Search" placeholder="Category name" maxLength={160} value={search} onChange={(event) => setSearch(event.target.value.slice(0, 160))} />
      <FilterSelect id="category-status-filter" label="Category filter" value={categoryFilter} onChange={setCategoryFilter} mobileIcon={<CircleDot aria-hidden="true" size={17} />} options={[{ value: "", label: "All categories" }, { value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }, { value: "primary", label: "Primary categories" }, { value: "subcategory", label: "Subcategories" }]} />
    </div>
    {(search || categoryFilter) && <div className="-mt-2 mb-5 flex flex-wrap gap-2" aria-label="Active filters">
      {search && <Button variant="secondary" className="px-3" onClick={() => setSearch("")}>Search: {search}<X aria-hidden="true" size={14} /></Button>}
      {categoryFilter && <Button variant="secondary" className="px-3" onClick={() => setCategoryFilter("")}>Category filter: {categoryFilter}<X aria-hidden="true" size={14} /></Button>}
    </div>}
    {adapterLoading || (adapter && loading) ? <LoadingState label="Loading categories" /> : adapterError !== null ? null : error !== null ? null : categories.length === 0 ? <EmptyState title="No categories yet" action={<Button variant="quiet" onClick={() => openCreate()}>Create a primary category</Button>}>Create a primary category, then add subcategories for its products.</EmptyState> : visibleCategoryTree.length === 0 ? <EmptyState title="No categories match">Try a different search or category filter.</EmptyState> : <>
      <div className="-mx-4 mb-3 overflow-x-auto overscroll-x-contain px-4 pb-2 md:mx-0 md:overflow-visible md:px-0" data-testid="mobile-category-list" aria-label="Primary categories, scroll horizontally to view slug, sort order, subcategory count, availability, and actions">
      <div className="mb-2 grid min-w-[712px] grid-cols-[12rem_9rem_5rem_6rem_7rem_3rem] gap-2 border-b-0 pb-0 md:min-w-0 md:grid-cols-[minmax(14rem,1fr)_minmax(8rem,0.65fr)_5rem_6rem_7rem_3rem] md:gap-3 md:border-b md:border-border md:pb-2" aria-hidden="true">
        <span className="eyebrow text-text-muted">Category</span><span className="eyebrow text-text-muted">Slug</span><span className="eyebrow text-center text-text-muted">Sort order</span><span className="eyebrow text-center text-text-muted">Subcategories</span><span className="eyebrow text-center text-text-muted">Availability</span><span className="sr-only">Actions</span>
      </div>
      <ul className="m-0 min-w-[712px] list-none p-0 md:min-w-0" aria-label="Primary categories">
        {visibleCategoryTree.map((node) => <li key={node.category.id} className="grid min-h-[5.5rem] grid-cols-[12rem_9rem_5rem_6rem_7rem_3rem] items-center gap-2 border-b border-border py-2 md:grid-cols-[minmax(14rem,1fr)_minmax(8rem,0.65fr)_5rem_6rem_7rem_3rem] md:gap-3 md:py-3">
          <div className="min-w-0">
            <Link href={`/categories/${encodeURIComponent(node.category.id)}`} className="break-words text-body font-medium text-text underline decoration-border-strong underline-offset-4 hover:decoration-text [overflow-wrap:anywhere]">{node.category.name}</Link>
            {node.category.description && <p className="mt-0.5 mb-0 break-words text-caption text-text-muted [overflow-wrap:anywhere]">{node.category.description}</p>}
            {node.children.length > 0 && <ul className="mt-1 mb-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-caption" aria-label={`Matching subcategories under ${node.category.name}`}>
              {node.children.map((child) => <li key={child.category.id}><Link className="text-text-muted underline decoration-border-strong underline-offset-2 hover:text-text" href={`/categories/${encodeURIComponent(child.category.id)}`}>{child.category.name}</Link></li>)}
            </ul>}
          </div>
          <span className="min-w-0 break-all text-small text-text-muted">/{node.category.slug}</span>
          <span className="text-center text-small text-text-muted">{node.category.sortOrder}</span>
          <span className="text-center text-small text-text-muted">{node.subcategoryCount}</span>
          <div className="flex justify-center"><Badge tone={node.category.isActive ? "success" : "neutral"}>{node.category.isActive ? "Active" : "Inactive"}</Badge></div>
          <div className="flex items-center justify-end gap-1">
            <ActionMenu label={`More actions for ${node.category.name}`} mobileSheet items={[
              { label: "View", href: `/categories/${encodeURIComponent(node.category.id)}` },
              { label: "Edit primary category", onSelect: () => openEdit(node.category) },
              { label: "Add subcategory", onSelect: () => openCreate(node.category.id) },
              { label: `${node.category.isActive ? "Deactivate" : "Activate"} primary category`, onSelect: () => requestAvailabilityChange(node.category) },
              { label: "Delete primary category", onSelect: () => { setDeleteError(""); setPendingDelete(node.category); } },
            ]} />
          </div>
        </li>)}
      </ul>
      </div>
    </>}
    {adapter && <CategoryDialog open={dialogOpen} category={selected} initialParentId={creationParentId} categories={categories} adapter={adapter} onClose={() => setDialogOpen(false)} onSaved={onSaved} />}
    {pendingAvailabilityChange && <ConfirmationDialog
      open
      title={`${pendingAvailabilityChange.isActive ? "Deactivate" : "Activate"} ${pendingAvailabilityChange.name}?`}
      description={pendingAvailabilityChange.isActive
        ? "This hides the category and its assigned products from the storefront. Nothing is deleted, and you can activate it again later."
        : "This makes the category available on the storefront again. Published products assigned to it can be browsed again."}
      confirmLabel={`${pendingAvailabilityChange.isActive ? "Deactivate" : "Activate"} category`}
      cancelLabel="Keep current availability"
      tone={pendingAvailabilityChange.isActive ? "danger" : "primary"}
      pending={savingAvailability}
      onCancel={() => { setPendingAvailabilityChange(null); setAvailabilityError(""); }}
      onConfirm={() => void changeAvailability()}
    >
      {availabilityError && <Feedback title="Availability was not changed">{availabilityError}</Feedback>}
    </ConfirmationDialog>}
    {pendingDelete && <ConfirmationDialog
      open
      title={!pendingDelete.parentId && categories.some((item) => item.parentId === pendingDelete.id) ? "Delete the subcategories first" : pendingDelete.parentId ? `Delete subcategory ${pendingDelete.name}?` : `Delete primary category ${pendingDelete.name}?`}
      description={!pendingDelete.parentId && categories.some((item) => item.parentId === pendingDelete.id)
        ? `${categories.filter((item) => item.parentId === pendingDelete.id).length} subcategories still belong to ${pendingDelete.name}. Delete those subcategories first. Products assigned to a subcategory must be moved or deleted separately; category deletion never removes products.`
        : pendingDelete.parentId
        ? "This permanently removes the subcategory. Products are not deleted with it, so move or delete any assigned products first."
        : "This permanently removes the primary category. Delete all of its subcategories first. Products are not deleted with categories; move or delete assigned products before deleting their subcategory."}
      confirmLabel={!pendingDelete.parentId && categories.some((item) => item.parentId === pendingDelete.id) ? "Understood" : "Delete category"}
      cancelLabel={!pendingDelete.parentId && categories.some((item) => item.parentId === pendingDelete.id) ? "Close" : "Cancel"}
      tone={!pendingDelete.parentId && categories.some((item) => item.parentId === pendingDelete.id) ? "primary" : "danger"}
      pending={deleting}
      onCancel={() => { if (!deleting) { setPendingDelete(null); setDeleteError(""); } }}
      onConfirm={() => {
        if (!pendingDelete.parentId && categories.some((item) => item.parentId === pendingDelete.id)) {
          setPendingDelete(null);
          return;
        }
        void deleteCategory();
      }}
    >
      {deleteError && <Feedback title="Category was not deleted">{deleteError}</Feedback>}
    </ConfirmationDialog>}
    <Button aria-label="New primary category" onClick={() => openCreate()} className="fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-10 size-14 min-h-14 min-w-14 gap-0 rounded-xl p-0 shadow-overlay sm:hidden"><Plus aria-hidden="true" size={22} /><span className="sr-only">New primary category</span></Button>
  </Shell>;
}

export function PrimaryCategoryPage({ primaryCategoryId, adapter: providedAdapter, Shell = AdminShell }: {
  primaryCategoryId: string;
  adapter?: NonNullable<ReturnType<typeof useCatalogueAdapter>["adapter"]>;
  Shell?: ShellComponent;
}) {
  const catalogue = useCatalogueAdapter();
  const adapter = providedAdapter ?? catalogue.adapter;
  const adapterError = providedAdapter ? null : catalogue.error;
  const retryAdapter = catalogue.retry;
  const [category, setCategory] = useState<Category | null>(null);
  const [allCategories, setAllCategories] = useState<Category[]>([]);
  const [subcategories, setSubcategories] = useState<Subcategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [availabilityError, setAvailabilityError] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selected, setSelected] = useState<Category | null>(null);
  const [pendingAvailabilityChange, setPendingAvailabilityChange] = useState<Subcategory | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Subcategory | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeRevision, setNoticeRevision] = useState(0);
  const requestId = useRef(0);
  const lock = useRef(new SubmissionLock());

  const load = useCallback(async () => {
    if (!adapter) return;
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const allCategories = await adapter.listCategories();
      const children = adapter.listSubcategories
        ? await adapter.listSubcategories(primaryCategoryId)
        : allCategories.filter((item) => item.parentId === primaryCategoryId).map((item) => ({ ...item, productCount: 0 }));
      const parentCategory = allCategories.find((item) => item.id === primaryCategoryId);
      if (!parentCategory) throw new CatalogueError("The category could not be found.", "CATEGORY_NOT_FOUND", 404);
      if (currentRequest === requestId.current) {
        setCategory(parentCategory);
        setAllCategories(allCategories);
        setSubcategories(children);
      }
    } catch (reason) {
      if (currentRequest === requestId.current) setError(reason);
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [adapter, primaryCategoryId]);
  useEffect(() => { void load(); return () => { requestId.current += 1; }; }, [load]);

  function openCreate() { setSelected(null); setDialogOpen(true); }
  function openEdit(item: Category) { setSelected(item); setDialogOpen(true); }
  function onSaved(item: Category) {
    if (item.id === primaryCategoryId) setCategory(item);
    void load();
    setDialogOpen(false);
    setNotice(`${item.name} saved.`);
    setNoticeRevision((value) => value + 1);
  }
  async function updateAvailability() {
    const item = pendingAvailabilityChange;
    if (!adapter || !item || !lock.current.tryAcquire()) return;
    setSaving(true);
    setAvailabilityError("");
    try {
      const updated = await adapter.updateCategory(item.id, { isActive: !item.isActive });
      setSubcategories((current) => current.map((row) => row.id === updated.id ? { ...row, ...updated } : row));
      setPendingAvailabilityChange(null);
      setNotice(`${updated.name} ${updated.isActive ? "activated" : "deactivated"}.`);
      setNoticeRevision((value) => value + 1);
    } catch (reason) {
      setAvailabilityError(userMessage(reason));
    } finally {
      lock.current.release();
      setSaving(false);
    }
  }
  async function deleteSubcategory() {
    const item = pendingDelete;
    if (!adapter || !adapter.deleteCategory || !item || !lock.current.tryAcquire()) return;
    setSaving(true);
    setDeleteError("");
    try {
      await adapter.deleteCategory(item.id);
      setSubcategories((current) => current.filter((row) => row.id !== item.id));
      setAllCategories((current) => current.filter((row) => row.id !== item.id));
      setPendingDelete(null);
      setNotice(`${item.name} deleted.`);
      setNoticeRevision((value) => value + 1);
    } catch (reason) {
      setDeleteError(userMessage(reason));
    } finally {
      lock.current.release();
      setSaving(false);
    }
  }

  return <Shell>
    <Link href="/categories" aria-label="Back to categories" title="Back to categories" className="mb-2 inline-flex size-11 items-center justify-center text-text-muted hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"><ArrowLeft aria-hidden="true" size={20} /></Link>
    <PageHeader eyebrow={category?.parentId ? "Subcategory" : "Primary category"} title={category?.name ?? "Primary category"} description={category?.description ?? "Manage the subcategories and products grouped here."} mobileActionsInline showDivider={false} actions={category?.parentId ? undefined : <Button onClick={openCreate} disabled={!category}><Plus aria-hidden="true" size={16} />Add subcategory</Button>} />
    {adapterError !== null && <Feedback title="Catalogue couldn't be loaded" action={<Button variant="quiet" onClick={retryAdapter}>Try again</Button>}>Your catalogue has not been changed.</Feedback>}
    {notice && <Feedback key={noticeRevision} tone="success" title="Category updated">{notice}</Feedback>}
    {error !== null && <Feedback title="Category couldn't be loaded or updated" action={<Button variant="quiet" onClick={() => void load()}>Try again</Button>}>{userMessage(error)}</Feedback>}
    {loading ? <LoadingState label="Loading subcategories" /> : category && subcategories.length === 0 ? <EmptyState title={category.parentId ? "No nested categories" : "No subcategories yet"} action={category.parentId ? undefined : <Button onClick={openCreate}>Add a subcategory</Button>}>{category.parentId ? "This existing nested category is empty. New nested categories can only be added under primary categories." : "Products belong in subcategories under this primary category."}</EmptyState> : category && <>
      <div className="-mx-4 mb-3 overflow-x-auto overscroll-x-contain px-4 pb-2 md:mx-0 md:overflow-visible md:px-0" data-testid="mobile-subcategory-list" aria-label={`Subcategories under ${category.name}, scroll horizontally to view slug, sort order, product count, availability, and actions`}>
      <div className="mb-2 grid min-w-[712px] grid-cols-[12rem_9rem_5rem_6rem_7rem_3rem] gap-2 border-b-0 pb-0 md:min-w-0 md:grid-cols-[minmax(14rem,1fr)_minmax(8rem,0.8fr)_5rem_7rem_7rem_3rem] md:gap-3 md:border-b md:border-border md:pb-2" aria-hidden="true">
        <span className="eyebrow text-text-muted">Subcategory</span><span className="eyebrow text-text-muted">Slug</span><span className="eyebrow text-center text-text-muted">Sort order</span><span className="eyebrow text-center text-text-muted">Products</span><span className="eyebrow text-center text-text-muted">Availability</span><span className="sr-only">Actions</span>
      </div>
      <ul aria-label={`Subcategories under ${category.name}`} className="m-0 min-w-[712px] list-none p-0 md:min-w-0">
        {subcategories.map((item) => <li key={item.id} className="grid min-h-[5.5rem] grid-cols-[12rem_9rem_5rem_6rem_7rem_3rem] items-center gap-2 border-b border-border py-2 md:grid-cols-[minmax(14rem,1fr)_minmax(8rem,0.8fr)_5rem_7rem_7rem_3rem] md:gap-3 md:py-3">
          <div className="min-w-0">
            <p className="m-0 break-words text-body font-medium text-text [overflow-wrap:anywhere]">{item.name}</p>
            {item.description && <p className="mt-0.5 mb-0 break-words text-caption text-text-muted [overflow-wrap:anywhere]">{item.description}</p>}
          </div>
          <span className="min-w-0 break-all text-small text-text-muted">/{item.slug}</span>
          <span className="text-center text-small text-text-muted">{item.sortOrder}</span>
          <span className="text-center text-small text-text-muted">{item.productCount}</span>
          <div className="flex justify-center"><Badge tone={item.isActive ? "success" : "neutral"}>{item.isActive ? "Active" : "Inactive"}</Badge></div>
          <div className="flex items-center justify-end gap-1">
            <ActionMenu label={`More actions for ${item.name}`} mobileSheet items={[
              { label: "Edit subcategory", onSelect: () => openEdit(item) },
              { label: item.isActive ? "Deactivate subcategory" : "Activate subcategory", onSelect: () => setPendingAvailabilityChange(item) },
              { label: "Delete subcategory", onSelect: () => { setDeleteError(""); setPendingDelete(item); } },
            ]} />
          </div>
        </li>)}
      </ul>
      </div>
    </>}
    {adapter && category && <CategoryDialog open={dialogOpen} category={selected} initialParentId={primaryCategoryId} categories={allCategories} adapter={adapter} onClose={() => setDialogOpen(false)} onSaved={onSaved} />}
    {pendingAvailabilityChange && <ConfirmationDialog open title={`${pendingAvailabilityChange.isActive ? "Deactivate" : "Activate"} ${pendingAvailabilityChange.name}?`} description={pendingAvailabilityChange.isActive ? "This hides the subcategory and its assigned products from the storefront. Nothing is deleted." : "This makes the subcategory and eligible published products available on the storefront again."} confirmLabel={`${pendingAvailabilityChange.isActive ? "Deactivate" : "Activate"} subcategory`} cancelLabel="Cancel" tone={pendingAvailabilityChange.isActive ? "danger" : "primary"} pending={saving} onCancel={() => { setPendingAvailabilityChange(null); setAvailabilityError(""); }} onConfirm={() => void updateAvailability()}>{availabilityError && <Feedback title="Availability was not changed">{availabilityError}</Feedback>}</ConfirmationDialog>}
    {pendingDelete && <ConfirmationDialog
      open
      title={pendingDelete.productCount > 0 ? "Move products before deleting" : `Delete subcategory ${pendingDelete.name}?`}
      description={pendingDelete.productCount > 0
        ? `${pendingDelete.productCount} products are assigned to this subcategory. Move them to another subcategory or delete them first. Deleting a subcategory never deletes its products.`
        : "This permanently removes the empty subcategory. No products will be deleted."}
      confirmLabel={pendingDelete.productCount > 0 ? "Understood" : "Delete subcategory"}
      cancelLabel={pendingDelete.productCount > 0 ? "Close" : "Cancel"}
      tone={pendingDelete.productCount > 0 ? "primary" : "danger"}
      pending={saving}
      onCancel={() => { if (!saving) { setPendingDelete(null); setDeleteError(""); } }}
      onConfirm={() => pendingDelete.productCount > 0 ? setPendingDelete(null) : void deleteSubcategory()}
    >{deleteError && <Feedback title="Subcategory was not deleted">{deleteError}</Feedback>}</ConfirmationDialog>}
  </Shell>;
}

export function CategoryDialog({ open, category, initialParentId = null, categories, adapter, onClose, onSaved }: {
  open: boolean;
  category: Category | null;
  initialParentId?: string | null;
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
      const nextDraft = item ? { name: item.name, slug: item.slug, description: item.description ?? "", parentId: item.parentId ?? "", sortOrder: String(item.sortOrder), isActive: item.isActive } : { ...blankDraft(), parentId: initialParentId ?? "" };
      setDraft(nextDraft);
      setInitialDraft(nextDraft);
      setSlugTouched(Boolean(item));
      setErrors({}); setError(""); setDiscardConfirmationOpen(false);
      requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("#category-name")?.focus());
    }
  }, [open, category, initialParentId]);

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
    <div className="flex items-start justify-between border-b border-border pb-4"><div><p className="m-0 eyebrow text-text-muted">Catalogue</p><h2 id="category-dialog-title" className="mt-1 mb-0 font-display text-title font-normal">{category ? "Edit category" : draft.parentId ? "New subcategory" : "New primary category"}</h2></div><IconButton label="Close category form" onClick={requestClose} disabled={saving}><X aria-hidden="true" size={17} /></IconButton></div>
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
        <option value="">No parent</option>{categories.filter((item) => (item.parentId === null || item.id === category?.parentId) && item.id !== category?.id && !descendants.has(item.id)).map((item) => <option key={item.id} value={item.id}>{item.name}{item.isActive ? "" : " (inactive)"}</option>)}
      </SelectField>
      <p className="-mt-3 mb-0 text-caption text-text-muted">Leave the parent empty to create a primary grouping. Products are assigned to subcategories.</p>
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
