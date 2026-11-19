"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition, type ChangeEvent } from "react";
import { catalogueHref, SORT_OPTIONS, type CatalogueQuery } from "../../lib/catalogue/query";
import { cx } from "../ui/cx";
import { CloseIcon, FiltersIcon, SearchIcon } from "../ui/icons";

type Facets = { sizes: string[]; colours: Array<{ value: string; swatch?: string }> };
type Props = { basePath: string; query: CatalogueQuery; facets: Facets };

const select =
  "h-10 w-full appearance-none rounded-pill border border-border-strong/70 bg-surface-raised/80 bg-[length:12px] bg-[right_0.9rem_center] bg-no-repeat pl-4 pr-9 text-small text-text transition-colors duration-300 hover:border-text focus-visible:border-text focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--color-text)] lg:w-auto lg:min-w-36";
const chevron =
  "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none'%3E%3Cpath d='m3 6 5 5 5-5' stroke='%23660033'/%3E%3C/svg%3E\")]";

const checkbox =
  `size-[18px] cursor-pointer appearance-none rounded-[5px] border border-border-strong bg-surface-raised checked:border-action checked:bg-action checked:bg-[url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none'%3E%3Cpath d='m3.5 8.5 3 3 6-7' stroke='%23ffffe3' stroke-width='1.4'/%3E%3C/svg%3E")] checked:bg-[length:12px] checked:bg-center checked:bg-no-repeat`;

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
    // Search on the left, sort and filters on the right. CatalogueView makes it a sticky glass bar.
    <div aria-busy={pending || undefined}>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-6">
        <div className="flex items-center gap-3">
          <form role="search" action={basePath} method="get" className="relative min-w-0 flex-1 lg:w-80 lg:flex-none">
            <label htmlFor="search" className="sr-only">
              Search the collection
            </label>
            <input
              id="search"
              name="q"
              type="search"
              defaultValue={query.q}
              maxLength={120}
              placeholder="Search"
              autoComplete="off"
              className="h-11 w-full rounded-pill border border-border-strong/70 bg-surface-raised/80 pl-5 pr-12 text-body-lg text-text placeholder:text-text-subtle transition-colors duration-300 hover:border-text focus-visible:border-text focus-visible:outline-none lg:text-small"
            />
            {query.size ? <input type="hidden" name="size" value={query.size} /> : null}
            {query.color ? <input type="hidden" name="color" value={query.color} /> : null}
            {query.inStock ? <input type="hidden" name="inStock" value="true" /> : null}
            <button
              type="submit"
              aria-label="Search"
              className="absolute right-0.5 top-0.5 flex size-10 items-center justify-center rounded-pill text-text transition-colors duration-300 hover:bg-text/8"
            >
              <SearchIcon />
            </button>
          </form>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((o) => !o)}
            className="inline-flex h-11 shrink-0 items-center gap-2 rounded-pill border border-border-strong/70 px-4 text-small text-text transition-colors duration-300 hover:border-text aria-expanded:bg-text aria-expanded:text-text-inverse lg:hidden"
          >
            {open ? <CloseIcon width={16} height={16} /> : <FiltersIcon width={16} height={16} />}
            {open ? "Close" : "Filters"}
            {!open && (query.size || query.color || query.inStock) ? (
              <span className="flex size-5 items-center justify-center rounded-pill bg-text text-[0.625rem] text-text-inverse">
                {[query.size, query.color, query.inStock].filter(Boolean).length}
              </span>
            ) : null}
          </button>
        </div>

        <form
          id={panelId}
          action={basePath}
          method="get"
          className={cx("gap-3 pb-1 sm:grid-cols-2 lg:flex lg:flex-1 lg:items-center lg:justify-end lg:gap-5 lg:pb-0", open ? "grid" : "hidden")}
        >
          {query.q ? <input type="hidden" name="q" value={query.q} /> : null}
          <div className="flex items-center gap-3">
            <label htmlFor={`${panelId}-sort`} className="w-14 shrink-0 text-caption text-text-muted lg:w-auto">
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
          <div className="flex items-center gap-3">
            <label htmlFor={`${panelId}-size`} className="w-14 shrink-0 text-caption text-text-muted lg:w-auto">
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
          <div className="flex items-center gap-3">
            <label htmlFor={`${panelId}-color`} className="w-14 shrink-0 text-caption text-text-muted lg:w-auto">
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
          {/* Without JavaScript the selects need an explicit submit. */}
          {hydrated ? null : (
            <button type="submit" className="link-static inline-flex min-h-6 items-center self-center text-small text-text">
              Apply
            </button>
          )}
          {pending ? <span className="text-caption text-text-muted">Updating…</span> : null}
        </form>
      </div>
    </div>
  );
}
