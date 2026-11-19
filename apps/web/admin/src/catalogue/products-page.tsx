"use client";

import Link from "next/link";
import { ListFilter, Pencil, Plus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import { AdminShell } from "../components/admin-shell";
import { Badge, EmptyState, Feedback, LoadingState, PreviewStatus } from "../components/feedback";
import { SelectField, SearchInput } from "../components/form-field";
import { Button, ButtonLink } from "../components/button";
import { ActionMenu } from "../components/action-menu";
import { DataTable } from "../components/data-table";
import { Pagination } from "../components/pagination";
import { PageHeader } from "../components/page-header";
import { userMessage } from "./errors";
import { useCatalogueAdapter } from "./use-catalogue-adapter";
import { RequestSequence, resetAfterStatusMutation } from "./pagination";
import { productStatusActionLabels, productStatusTransitions, statusConfirmation } from "./status-confirmation";
import { normalizeProductSearch, productSearchLimit } from "./search";
import { ConfirmationDialog } from "../components/confirmation-dialog";
import { SubmissionLock } from "./form-save";
import type { Category, Product, ProductQuery, ProductStatus } from "./types";
import type { CatalogueAdapter } from "./adapter";

const pageSize = 24;
const nextStatus: Record<ProductStatus, ProductStatus | null> = productStatusTransitions;
const statusAction = productStatusActionLabels;

type ShellComponent = ComponentType<{ children: ReactNode }>;

export function ProductsPage({ adapter: providedAdapter, Shell = AdminShell }: { adapter?: CatalogueAdapter; Shell?: ShellComponent } = {}) {
  const catalogue = useCatalogueAdapter();
  const adapter = providedAdapter ?? catalogue.adapter;
  const adapterError = providedAdapter ? null : catalogue.error;
  const adapterLoading = providedAdapter ? false : catalogue.isLoading;
  const retryAdapter = catalogue.retry;
  const isMock = providedAdapter ? false : catalogue.isMock;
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
  const categoryNames = useMemo(() => new Map(categories.map((item) => [item.id, item.name])), [categories]);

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

  return <Shell>
    {isMock && <PreviewStatus />}
    <PageHeader eyebrow="Catalogue" title="Products" description="Manage product details, variants and visibility." actions={<ButtonLink href="/products/new"><Plus aria-hidden="true" size={16} />Add product</ButtonLink>} />
    {adapterError !== null && <Feedback title="Catalogue couldn't be loaded" action={<Button variant="quiet" onClick={retryAdapter}>Try again</Button>}>Your catalogue has not been changed.</Feedback>}
    <form className="grid grid-cols-[minmax(180px,1.5fr)_minmax(150px,1fr)_minmax(140px,1fr)_auto] items-end gap-4 py-4 max-lg:grid-cols-2 max-sm:grid-cols-1" onSubmit={applyFilters} aria-label="Filter products">
      <SearchInput id="product-search" label="Search" placeholder="Product name" maxLength={productSearchLimit} value={searchDraft} onChange={(event) => setSearchDraft(event.target.value.slice(0, productSearchLimit))} />
      <SelectField id="category-filter" label="Category" value={categoryDraft} onChange={(event) => setCategoryDraft(event.target.value)}>
        <option value="">All categories</option>{categories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
      </SelectField>
      <SelectField id="status-filter" label="Status" value={statusDraft} onChange={(event) => setStatusDraft(event.target.value)}>
        <option value="">All statuses</option><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option>
      </SelectField>
      <Button variant="secondary" className="min-w-32 justify-self-start max-[560px]:w-full" type="submit"><ListFilter aria-hidden="true" size={16} />Apply filters</Button>
    </form>
    {(query.q || query.categoryId || query.status) && <div className="-mt-2 mb-5 flex flex-wrap gap-2" aria-label="Active filters">
      {query.q && <Button variant="secondary" className="px-3" onClick={() => { setSearchDraft(""); setQuery((current) => ({ ...current, q: undefined })); setCursor(null); setCursorHistory([]); }}>Search: {query.q}<X aria-hidden="true" size={14} /></Button>}
      {query.categoryId && <Button variant="secondary" className="px-3" onClick={() => { setCategoryDraft(""); setQuery((current) => ({ ...current, categoryId: undefined })); setCursor(null); setCursorHistory([]); }}>Category: {categoryNames.get(query.categoryId) ?? "Selected"}<X aria-hidden="true" size={14} /></Button>}
      {query.status && <Button variant="secondary" className="px-3" onClick={() => { setStatusDraft(""); setQuery((current) => ({ ...current, status: undefined })); setCursor(null); setCursorHistory([]); }}>Status: {query.status}<X aria-hidden="true" size={14} /></Button>}
    </div>}
    {actionError && !pendingProduct && <Feedback title="Status was not changed">{actionError}</Feedback>}
    {notice && <Feedback tone="success" title="Product status updated">{notice}</Feedback>}
    {error !== null && <Feedback title="Products couldn't be loaded" action={<Button variant="quiet" onClick={() => void load()}>Try again</Button>}>{userMessage(error)}</Feedback>}
    {adapterLoading || (adapter && loading) ? <LoadingState label="Loading products" /> : adapterError !== null ? null : error !== null ? null : products.length === 0 ? <EmptyState title="No products found" action={<Link className="inline-flex min-h-11 items-center text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="/products/new">Create a product</Link>}>Try another search or add the first product to this catalogue.</EmptyState> : <>
      <DataTable caption="Products in the catalogue">
          <thead className="max-md:sr-only"><tr><th className="w-[40%] pb-3 pr-3 eyebrow text-text-muted" scope="col">Product</th><th className="w-[25%] pb-3 pr-3 eyebrow text-text-muted" scope="col">Category</th><th className="w-[17%] pb-3 pr-3 eyebrow text-text-muted" scope="col">Status</th><th className="w-[18%] pb-3 eyebrow text-text-muted" scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{products.map((product) => <tr className="block border-b border-border py-3 md:table-row" key={product.id}>
            <td data-label="Product" className="block min-w-0 py-1.5 md:table-cell md:h-[52px] md:pr-3 md:py-2"><Link className="inline-flex min-h-11 max-w-full items-center break-words text-small text-text underline underline-offset-4 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text md:min-h-0" href={`/products/${product.id}`}>{product.name}</Link></td>
            <td data-label="Category" className="grid min-w-0 w-full grid-cols-[minmax(6rem,34%)_1fr] items-start gap-3 py-1.5 text-body before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:h-[52px] md:w-auto md:py-2 md:before:content-none"><span className="min-w-0 break-words [overflow-wrap:anywhere]">{categoryNames.get(product.categoryId) ?? "Category unavailable"}</span></td>
            <td data-label="Status" className="grid min-w-0 w-full grid-cols-[minmax(6rem,34%)_1fr] items-start gap-3 py-1.5 text-body before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:h-[52px] md:w-auto md:py-2 md:before:content-none"><Badge tone={product.status === "published" ? "success" : "neutral"}>{product.status}</Badge></td>
            <td data-label="Actions" className="flex items-center justify-between gap-3 py-1.5 before:content-[attr(data-label)] before:eyebrow before:text-text-muted md:table-cell md:text-right md:before:content-none"><div className="flex items-center justify-end gap-2"><Link className="inline-flex min-h-11 items-center gap-2 px-2 text-caption underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href={`/products/${product.id}`}><Pencil aria-hidden="true" size={14} /><span>Edit</span></Link><ActionMenu
              label={`More actions for ${product.name}`}
              disabled={busyProduct !== null}
              items={[
                { label: "Manage variants", href: `/products/${product.id}#variants` },
                { label: busyProduct === product.id ? "Saving…" : statusAction[product.status], onSelect: () => requestStatusChange(product), disabled: busyProduct !== null },
              ]}
            /></div></td>
          </tr>)}</tbody>
      </DataTable>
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
  </Shell>;
}
