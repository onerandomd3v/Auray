"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition, type ChangeEvent } from "react";
import { catalogueHref, SORT_OPTIONS, type CatalogueQuery } from "../../lib/catalogue/query";
import { cx } from "../ui/cx";
import { SearchIcon } from "../ui/icons";

type Facets = { sizes: string[]; colours: Array<{ value: string; swatch?: string }> };
type Props = { basePath: string; query: CatalogueQuery; facets: Facets };

const select =
  "h-10 w-full appearance-none border border-border-strong bg-surface-raised bg-[length:12px] bg-[right_0.75rem_center] bg-no-repeat pl-3 pr-9 text-small text-text transition-colors duration-300 hover:border-text focus-visible:border-text focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--color-text)]";
const chevron =
  "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none'%3E%3Cpath d='m3 6 5 5 5-5' stroke='%23660033'/%3E%3C/svg%3E\")]";

const checkbox =
  `size-[18px] cursor-pointer appearance-none border border-border-strong bg-surface-raised checked:border-action checked:bg-action checked:bg-[url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none'%3E%3Cpath d='m3.5 8.5 3 3 6-7' stroke='%23ffffe3' stroke-width='1.4'/%3E%3C/svg%3E")] checked:bg-[length:12px] checked:bg-center checked:bg-no-repeat`;

/**
 * Search, sort and filters. Plain GET forms, so everything works before hydration; with JavaScript a
 * change navigates immediately (URL stays the source of truth and is shareable).
 */
export function CatalogueFilters({ basePath, query, facets }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const panelId = useId();
  useEffect(() => setHydrated(true), []);

  const apply = (next: CatalogueQuery) => startTransition(() => router.replace(catalogueHref(basePath, next), { scroll: false }));
  const onSelect = (key: keyof CatalogueQuery) => (e: ChangeEvent<HTMLSelectElement>) => apply({ ...query, [key]: e.target.value || undefined });
  const sorts = SORT_OPTIONS.filter((s) => !s.searchOnly || query.q);

  return (
    <div className="flex flex-col gap-6" aria-busy={pending || undefined}>
      <form role="search" action={basePath} method="get" className="relative mx-auto w-full max-w-xl">
        <label htmlFor="search" className="sr-only">
          Search the collection
        </label>
        <input
          id="search"
          name="q"
          type="search"
          defaultValue={query.q}
          maxLength={120}
          placeholder="Search the collection"
          autoComplete="off"
          className="h-12 w-full border-b border-border-strong bg-transparent pl-1 pr-12 text-body-lg text-text placeholder:text-text-subtle transition-colors duration-300 hover:border-text focus-visible:border-text focus-visible:outline-none"
        />
        {query.size ? <input type="hidden" name="size" value={query.size} /> : null}
        {query.color ? <input type="hidden" name="color" value={query.color} /> : null}
        {query.inStock ? <input type="hidden" name="inStock" value="true" /> : null}
        <button type="submit" aria-label="Search" className="absolute right-0 top-0 flex size-12 items-center justify-center text-text transition-opacity duration-300 hover:opacity-60">
          <SearchIcon />
        </button>
      </form>

      <div className="flex items-center justify-between gap-4 lg:hidden">
        <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)} className="link-draw inline-flex min-h-11 items-center text-small text-text">
          {open ? "Hide filters" : "Filter and sort"}
        </button>
        {pending ? <span className="text-caption text-text-muted">Updating…</span> : null}
      </div>

      <form id={panelId} action={basePath} method="get" className={cx("grid gap-4 sm:grid-cols-2 lg:grid lg:grid-cols-[repeat(3,minmax(0,12rem))_auto_1fr] lg:items-end", open ? "grid" : "hidden")}>
        {query.q ? <input type="hidden" name="q" value={query.q} /> : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${panelId}-sort`} className="text-caption text-text-muted">
            Sort
          </label>
          <select id={`${panelId}-sort`} name="sort" defaultValue={query.sort ?? (query.q ? "relevance" : "newest")} onChange={onSelect("sort")} className={cx(select, chevron)}>
            {sorts.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${panelId}-size`} className="text-caption text-text-muted">
            Size
          </label>
          <select id={`${panelId}-size`} name="size" defaultValue={query.size ?? ""} onChange={onSelect("size")} className={cx(select, chevron)}>
            <option value="">All sizes</option>
            {facets.sizes.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${panelId}-color`} className="text-caption text-text-muted">
            Colour
          </label>
          <select id={`${panelId}-color`} name="color" defaultValue={query.color ?? ""} onChange={onSelect("color")} className={cx(select, chevron)}>
            <option value="">All colours</option>
            {facets.colours.map((c) => (
              <option key={c.value} value={c.value}>
                {c.value}
              </option>
            ))}
          </select>
        </div>
        <label className="flex h-10 cursor-pointer items-center gap-3 text-small text-text">
          <input
            type="checkbox"
            name="inStock"
            value="true"
            defaultChecked={query.inStock}
            onChange={(e) => apply({ ...query, inStock: e.target.checked || undefined })}
            className={checkbox}
          />
          In stock only
        </label>
        <div className="flex items-center gap-4 lg:justify-end">
          {/* Without JavaScript the selects need an explicit submit. */}
          {hydrated ? null : (
            <button type="submit" className="link-static inline-flex min-h-6 items-center text-small text-text">
              Apply
            </button>
          )}
          {pending ? <span className="hidden text-caption text-text-muted lg:inline">Updating…</span> : null}
        </div>
      </form>
    </div>
  );
}
