"use client";

import Link from "next/link";
import Image from "next/image";
import { CircleDot, ListFilter, Plus, Tags, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import { AdminShell } from "../components/admin-shell";
import { Badge, EmptyState, Feedback, LoadingState } from "../components/feedback";
import { SearchInput } from "../components/form-field";
import { FilterSelect } from "../components/filter-select";
import { Button, ButtonLink } from "../components/button";
import { ActionMenu } from "../components/action-menu";
import { DataTable } from "../components/data-table";
import { Pagination } from "../components/pagination";
import { PageHeader } from "../components/page-header";
import { userMessage } from "./errors";
import { useCatalogueAdapter } from "./use-catalogue-adapter";
import { RequestSequence, resetAfterStatusMutation } from "./pagination";
import { productStatusTransitions, statusConfirmation } from "./status-confirmation";
import { normalizeProductSearch, productSearchLimit } from "./search";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { SubmissionLock } from "./form-save";
import type { Category, Product, ProductQuery, ProductStatus } from "./types";
import type { CatalogueAdapter } from "./adapter";

const pageSize = 24;
const nextStatus: Record<ProductStatus, ProductStatus | null> = productStatusTransitions;

type ShellComponent = ComponentType<{ children: ReactNode }>;

export function ProductsPage({ adapter: providedAdapter, Shell = AdminShell }: { adapter?: CatalogueAdapter; Shell?: ShellComponent } = {}) {
  const catalogue = useCatalogueAdapter();
  const adapter = providedAdapter ?? catalogue.adapter;
  const adapterError = providedAdapter ? null : catalogue.error;
  const adapterLoading = providedAdapter ? false : catalogue.isLoading;
  const retryAdapter = catalogue.retry;
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [query, setQuery] = useState<ProductQuery>({ limit: pageSize });
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorHistory, setCursorHistory] = useState<Array<string | null>>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState("");
  const [categoryDraft, setCategoryDraft] = useState("");
  const [statusDraft, setStatusDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [busyProduct, setBusyProduct] = useState<string | null>(null);
  const [pendingProduct, setPendingProduct] = useState<Product | null>(null);
  const [pendingDeleteProduct, setPendingDeleteProduct] = useState<Product | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const requestId = useRef(new RequestSequence());
  const statusLock = useRef(new SubmissionLock());

  const load = useCallback(async () => {
    if (!adapter) return;
    const currentRequest = requestId.current.begin();
    setLoading(true);
    setError(null);
    try {
      const [categoryRows, page] = await Promise.all([
        adapter.listCategories(),
        adapter.listProducts({ ...query, cursor: cursor ?? undefined }),
      ]);
      if (requestId.current.isCurrent(currentRequest)) {
        setCategories(categoryRows);
        setProducts(page.data);
        setNextCursor(page.meta.nextCursor);
      }
    } catch (reason) {
      if (requestId.current.isCurrent(currentRequest)) setError(reason);
    } finally {
      if (requestId.current.isCurrent(currentRequest)) setLoading(false);
    }
  }, [adapter, cursor, query, refreshKey]);

  useEffect(() => { void load(); return () => { requestId.current.invalidate(); }; }, [load]);
  const categoryNames = useMemo(() => new Map(categories.map((item) => {
    const parent = item.parentId ? categories.find((candidate) => candidate.id === item.parentId) : undefined;
    return [item.id, parent ? `${parent.name} / ${item.name}` : item.name];
  })), [categories]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCursorHistory([]);
    setCursor(null);
    setQuery({
      limit: pageSize,
      ...(normalizeProductSearch(searchDraft) ? { q: normalizeProductSearch(searchDraft) } : {}),
      ...(categoryDraft ? { categoryId: categoryDraft } : {}),
      ...(statusDraft ? { status: statusDraft as ProductStatus } : {}),
    });
  }

  async function changeStatus(product: Product) {
    if (!adapter || !nextStatus[product.status] || !statusLock.current.tryAcquire()) return;
    const status = nextStatus[product.status]!;
    setBusyProduct(product.id);
    setActionError("");
    setNotice("");
    requestId.current.invalidate();
    try {
      const updated = await adapter.setProductStatus(product.id, status);
      setPendingProduct(null);
      setProducts((current) => query.status && query.status !== updated.status
        ? current.filter((item) => item.id !== updated.id)
        : current.map((item) => item.id === updated.id ? updated : item));
      const reset = resetAfterStatusMutation(query, updated.status);
      setCursor(reset?.cursor ?? null);
      setCursorHistory(reset?.history ?? []);
      setNotice(`${updated.name} is now ${updated.status}.`);
    } catch (reason) {
      setActionError(userMessage(reason));
    } finally {
      statusLock.current.release();
      setBusyProduct(null);
      setRefreshKey((current) => current + 1);
    }
  }

  function requestStatusChange(product: Product) {
    const status = nextStatus[product.status];
    if (!status) return;
    if (statusConfirmation(status, product.name)) { setActionError(""); setPendingProduct(product); }
    else void changeStatus(product);
  }

  async function deleteProduct(product: Product) {
    if (!adapter || !statusLock.current.tryAcquire()) return;
    setBusyProduct(product.id);
    setActionError("");
    setNotice("");
    requestId.current.invalidate();
    try {
      await adapter.deleteProduct(product.id);
      setPendingDeleteProduct(null);
      setProducts((current) => current.filter((item) => item.id !== product.id));
      setCursor(null);
      setCursorHistory([]);
      setNotice(`${product.name} was deleted.`);
    } catch (reason) {
      setActionError(reason instanceof Error && "code" in reason && reason.code === "PRODUCT_HAS_COMMERCE_HISTORY"
        ? "This product has order or stock-reservation history, so it cannot be deleted. It has been kept in the catalogue; archive it to hide it from the storefront."
        : userMessage(reason));
    } finally {
      statusLock.current.release();
      setBusyProduct(null);
      setRefreshKey((current) => current + 1);
    }
  }

  return <Shell>
    <PageHeader eyebrow="Catalogue" title="Products" description="Manage product details, variants and visibility." mobileActionsInline actions={<ButtonLink href="/products/new" aria-label="Add product" className="max-sm:hidden"><Plus aria-hidden="true" size={18} /><span>Add product</span></ButtonLink>} />
    {adapterError !== null && <Feedback title="Catalogue couldn't be loaded" action={<Button variant="quiet" onClick={retryAdapter}>Try again</Button>}>Your catalogue has not been changed.</Feedback>}
    <form className="sticky top-[76px] z-20 -mx-5 grid grid-cols-[minmax(180px,1.5fr)_minmax(150px,1fr)_minmax(140px,1fr)_auto] items-end gap-4 border-b border-border bg-surface px-5 py-4 max-lg:top-[76px] max-lg:grid-cols-2 max-sm:grid-cols-[minmax(0,1fr)_auto_auto_auto] max-sm:gap-2 sm:max-lg:-mx-8 sm:max-lg:px-8 lg:static lg:z-auto lg:mx-0 lg:border-0 lg:px-0" onSubmit={applyFilters} aria-label="Filter products">
      <SearchInput id="product-search" label="Search" placeholder="Product name" maxLength={productSearchLimit} value={searchDraft} onChange={(event) => setSearchDraft(event.target.value.slice(0, productSearchLimit))} />
      <FilterSelect id="category-filter" label="Category" value={categoryDraft} onChange={setCategoryDraft} options={[
        { value: "", label: "All categories" },
        ...categories.map((item) => ({ value: item.id, label: item.name })),
      ]} mobileIcon={<Tags aria-hidden="true" size={17} />} />
      <FilterSelect id="status-filter" label="Status" value={statusDraft} onChange={setStatusDraft} options={[
        { value: "", label: "All statuses" },
        { value: "draft", label: "Draft" },
        { value: "published", label: "Published" },
        { value: "archived", label: "Archived" },
      ]} mobileIcon={<CircleDot aria-hidden="true" size={17} />} />
      <Button variant="secondary" aria-label="Apply filters" className="min-w-32 justify-self-start max-[560px]:w-full max-sm:size-11 max-sm:min-h-11 max-sm:min-w-11 max-sm:gap-0 max-sm:justify-center max-sm:px-0" type="submit"><ListFilter aria-hidden="true" size={16} /><span className="max-sm:sr-only">Apply filters</span></Button>
    </form>
    {(query.q || query.categoryId || query.status) && <div className="-mt-2 mb-5 flex flex-wrap gap-2" aria-label="Active filters">
      {query.q && <Button variant="secondary" className="px-3" onClick={() => { setSearchDraft(""); setQuery((current) => ({ ...current, q: undefined })); setCursor(null); setCursorHistory([]); }}>Search: {query.q}<X aria-hidden="true" size={14} /></Button>}
      {query.categoryId && <Button variant="secondary" className="px-3" onClick={() => { setCategoryDraft(""); setQuery((current) => ({ ...current, categoryId: undefined })); setCursor(null); setCursorHistory([]); }}>Category: {categoryNames.get(query.categoryId) ?? "Selected"}<X aria-hidden="true" size={14} /></Button>}
      {query.status && <Button variant="secondary" className="px-3" onClick={() => { setStatusDraft(""); setQuery((current) => ({ ...current, status: undefined })); setCursor(null); setCursorHistory([]); }}>Status: {query.status}<X aria-hidden="true" size={14} /></Button>}
    </div>}
    {actionError && !pendingProduct && !pendingDeleteProduct && <Feedback title="Product action was not completed">{actionError}</Feedback>}
    {notice && <Feedback tone="success" title="Product status updated">{notice}</Feedback>}
    {error !== null && <Feedback title="Products couldn't be loaded" action={<Button variant="quiet" onClick={() => void load()}>Try again</Button>}>{userMessage(error)}</Feedback>}
    {adapterLoading || (adapter && loading) ? <LoadingState label="Loading products" /> : adapterError !== null ? null : error !== null ? null : products.length === 0 ? <EmptyState title="No products found" action={<Link className="inline-flex min-h-11 items-center text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/products/new">Create a product</Link>}>Try another search or add the first product to this catalogue.</EmptyState> : <>
      <div className="-mx-4 mb-3 overflow-x-auto overscroll-x-contain px-4 pb-2 md:hidden" data-testid="mobile-product-list" aria-label="Products, scroll horizontally to view category, status, and actions">
        <ul className="m-0 min-w-[584px] list-none divide-y divide-border border-b border-border p-0">
          {products.map((product) => <li key={product.id} className="grid min-h-[5.5rem] grid-cols-[4.5rem_10rem_9rem_6rem_5rem] items-center gap-2 py-2">
            <Link href={`/products/${product.id}`} aria-label={`View ${product.name}`} className="grid size-[4.5rem] shrink-0 place-items-center overflow-hidden bg-surface-sunken text-title font-medium text-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">
              {product.thumbnailUrl ? <Image src={product.thumbnailUrl} alt="" width={72} height={72} unoptimized className="size-full object-cover" /> : Array.from(product.name.trim())[0]?.toLocaleUpperCase() ?? "?"}
            </Link>
            <Link href={`/products/${product.id}`} className="min-w-0 break-words text-body font-medium text-text underline underline-offset-4 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text">{product.name}</Link>
            <span className="min-w-0 break-words text-small text-text-muted [overflow-wrap:anywhere]">{categoryNames.get(product.categoryId) ?? "Category unavailable"}</span>
            <Badge tone={product.status === "published" ? "success" : "neutral"}>{product.status}</Badge>
            <div className="flex items-center justify-end gap-1">
              <ActionMenu
                label={`More actions for ${product.name}`}
                disabled={busyProduct !== null}
                mobileSheet
                items={[
                  { label: "Edit product", href: `/products/${product.id}` },
                  { label: "Archive product", onSelect: () => requestStatusChange(product), disabled: busyProduct !== null || product.status !== "published" },
                  { label: "Delete product", onSelect: () => { setActionError(""); setPendingDeleteProduct(product); }, disabled: busyProduct !== null },
                ]}
              />
            </div>
          </li>)}
        </ul>
      </div>
      <div className="hidden md:block">
      <DataTable caption="Products in the catalogue">
          <thead className="max-md:sr-only"><tr><th className="w-[40%] pb-3 pr-3 eyebrow text-text-muted" scope="col">Product</th><th className="w-[25%] pb-3 pr-3 eyebrow text-text-muted" scope="col">Category</th><th className="w-[17%] pb-3 pr-3 eyebrow text-text-muted" scope="col">Status</th><th className="w-[18%] pb-3 eyebrow text-text-muted" scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{products.map((product) => <tr className="block border-b border-border py-3 md:table-row" key={product.id}>
            <td data-label="Product" className="block min-w-0 py-1.5 md:table-cell md:h-[52px] md:pr-3 md:py-2"><Link className="inline-flex min-h-11 max-w-full items-center gap-3 break-words text-small text-text underline underline-offset-4 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text md:min-h-0" href={`/products/${product.id}`}>
              <span className="grid size-10 shrink-0 place-items-center overflow-hidden bg-surface-sunken text-body font-medium text-text-muted" aria-hidden="true">
                {product.thumbnailUrl ? <Image src={product.thumbnailUrl} alt="" width={40} height={40} unoptimized className="size-full object-cover" /> : Array.from(product.name.trim())[0]?.toLocaleUpperCase() ?? "?"}
              </span>
              <span>{product.name}</span>
            </Link></td>
            <td data-label="Category" className="grid min-w-0 w-full grid-cols-[minmax(6rem,34%)_1fr] items-start gap-3 py-1.5 text-body before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:h-[52px] md:w-auto md:py-2 md:before:content-none"><span className="min-w-0 break-words [overflow-wrap:anywhere]">{categoryNames.get(product.categoryId) ?? "Category unavailable"}</span></td>
            <td data-label="Status" className="grid min-w-0 w-full grid-cols-[minmax(6rem,34%)_1fr] items-start gap-3 py-1.5 text-body before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:h-[52px] md:w-auto md:py-2 md:before:content-none"><Badge tone={product.status === "published" ? "success" : "neutral"}>{product.status}</Badge></td>
            <td data-label="Actions" className="flex items-center justify-between gap-3 py-1.5 before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:text-right md:before:content-none"><div className="flex items-center justify-end gap-2"><ActionMenu
              label={`More actions for ${product.name}`}
              disabled={busyProduct !== null}
              items={[
                { label: "Edit product", href: `/products/${product.id}` },
                { label: "Archive product", onSelect: () => requestStatusChange(product), disabled: busyProduct !== null || product.status !== "published" },
                { label: "Delete product", onSelect: () => { setActionError(""); setPendingDeleteProduct(product); }, disabled: busyProduct !== null },
              ]}
            /></div></td>
          </tr>)}</tbody>
      </DataTable>
      </div>
      <Pagination page={cursorHistory.length + 1} busy={loading} canPrevious={Boolean(cursorHistory.length)} canNext={Boolean(nextCursor)} onPrevious={() => {
        const history = [...cursorHistory];
        const previous = history.pop() ?? null;
        setCursorHistory(history);
        setCursor(previous);
      }} onNext={() => {
        if (!nextCursor) return;
        setCursorHistory((history) => [...history, cursor]);
        setCursor(nextCursor);
      }} />
    </>}
    {pendingProduct && (() => {
      const status = nextStatus[pendingProduct.status]!;
      const confirmation = statusConfirmation(status, pendingProduct.name)!;
      return <ConfirmationDialog
        open
        title={confirmation.title}
        description={confirmation.description}
        confirmLabel={confirmation.confirmLabel}
        tone={confirmation.tone}
        pending={busyProduct !== null}
        onCancel={() => { setPendingProduct(null); setActionError(""); }}
        onConfirm={() => void changeStatus(pendingProduct)}
      >
        {actionError && <Feedback title="Status was not changed">{actionError}</Feedback>}
      </ConfirmationDialog>;
    })()}
    {pendingDeleteProduct && <ConfirmationDialog
      open
      title={`Delete ${pendingDeleteProduct.name}?`}
      description="This permanently removes the product and its images from the catalogue. Products with order or stock-reservation history cannot be deleted."
      confirmLabel="Delete product"
      cancelLabel="Keep product"
      tone="danger"
      pending={busyProduct !== null}
      onCancel={() => { setPendingDeleteProduct(null); setActionError(""); }}
      onConfirm={() => void deleteProduct(pendingDeleteProduct)}
    >
      {actionError && <Feedback title="Product was not deleted">{actionError}</Feedback>}
    </ConfirmationDialog>}
    <ButtonLink href="/products/new" aria-label="Add product" className="fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-30 size-14 min-h-14 min-w-14 gap-0 rounded-xl p-0 shadow-overlay sm:hidden"><Plus aria-hidden="true" size={22} /><span className="sr-only">Add product</span></ButtonLink>
  </Shell>;
}
