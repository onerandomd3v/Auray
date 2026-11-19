import type { ProductQuery, ProductSort } from "../api/types";

/** Products per page. The API caps `limit` at 100; clients must not infer totals from pages. */
export const PAGE_SIZE = 12;

export type CatalogueQuery = {
  q?: string;
  size?: string;
  color?: string;
  inStock?: boolean;
  sort?: ProductSort;
};

export const SORT_OPTIONS: Array<{ value: ProductSort; label: string; searchOnly?: boolean }> = [
  { value: "relevance", label: "Best match", searchOnly: true },
  { value: "newest", label: "Newest" },
  { value: "price_asc", label: "Price, low to high" },
  { value: "price_desc", label: "Price, high to low" },
  { value: "name_asc", label: "Name, A to Z" },
];

const SORTS = new Set(SORT_OPTIONS.map((s) => s.value));

type SearchParams = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const clean = (v: string | string[] | undefined, max: number) => {
  const s = first(v)?.trim();
  return s ? s.slice(0, max) : undefined;
};

/**
 * Parses untrusted URL search params into a catalogue query, enforcing the contract's limits
 * (q ≤ 120, size ≤ 80, color ≤ 100 characters; sort from the documented enum).
 */
export function parseCatalogueQuery(params: SearchParams): CatalogueQuery {
  const sort = first(params.sort);
  const inStock = first(params.inStock);
  return {
    q: clean(params.q, 120),
    size: clean(params.size, 80),
    color: clean(params.color, 100),
    inStock: inStock === "true" || inStock === "1" ? true : undefined,
    sort: sort && SORTS.has(sort as ProductSort) ? (sort as ProductSort) : undefined,
  };
}

export function toProductQuery(query: CatalogueQuery, category?: string): ProductQuery {
  return { ...query, category, limit: PAGE_SIZE };
}

/** Builds a catalogue URL from a query, dropping empty values so links stay clean and shareable. */
export function catalogueHref(basePath: string, query: CatalogueQuery): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.size) params.set("size", query.size);
  if (query.color) params.set("color", query.color);
  if (query.inStock) params.set("inStock", "true");
  if (query.sort) params.set("sort", query.sort);
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export type ActiveFilter = { key: keyof CatalogueQuery; label: string; removeHref: string };

/** One removable chip per active refinement (sort is a view setting, not a filter). */
export function activeFilters(basePath: string, query: CatalogueQuery): ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  const without = (key: keyof CatalogueQuery) => catalogueHref(basePath, { ...query, [key]: undefined });
  if (query.q) chips.push({ key: "q", label: `“${query.q}”`, removeHref: without("q") });
  if (query.size) chips.push({ key: "size", label: `Size ${query.size}`, removeHref: without("size") });
  if (query.color) chips.push({ key: "color", label: query.color, removeHref: without("color") });
  if (query.inStock) chips.push({ key: "inStock", label: "In stock only", removeHref: without("inStock") });
  return chips;
}

export const hasRefinements = (query: CatalogueQuery) => Boolean(query.q || query.size || query.color || query.inStock);
