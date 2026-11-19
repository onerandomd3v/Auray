import Link from "next/link";
import { api } from "../../lib/api";
import type { Category } from "../../lib/api/types";
import { activeFilters, catalogueHref, hasRefinements, parseCatalogueQuery, toProductQuery } from "../../lib/catalogue/query";
import { facetsFrom } from "../../lib/catalogue/variants";
import { PageHeader } from "../layout/page-header";
import { ButtonLink, EmptyState } from "../ui";
import { CatalogueFilters } from "./catalogue-filters";
import { CategoryTabs } from "./category-tabs";
import { LoadMore } from "./load-more";
import { ProductGrid } from "./product-grid";

type CatalogueViewProps = {
  basePath: string;
  title: string;
  description?: string | null;
  category?: Category;
  categories: Category[];
  searchParams: Record<string, string | string[] | undefined>;
};

/** Shared listing for /shop and /shop/[category]: search, sort, filters, chips, grid and pagination. */
export async function CatalogueView({ basePath, title, description, category, categories, searchParams }: CatalogueViewProps) {
  const query = parseCatalogueQuery(searchParams);
  const [page, facetSource] = await Promise.all([
    api().listProducts(toProductQuery(query, category?.slug)),
    // The contract has no facet endpoint, so filter options come from the unfiltered listing.
    api().listProducts({ category: category?.slug, limit: 100 }),
  ]);
  const facets = facetsFrom(facetSource.data);
  const chips = activeFilters(basePath, query);
  const refined = hasRefinements(query);

  return (
    <div className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <PageHeader
        align="editorial"
        eyebrow={query.q ? "Search" : category ? "Shop" : "Shop all"}
        title={query.q ? `Results for “${query.q}”` : title}
        description={query.q ? undefined : description ?? undefined}
      />
      <CategoryTabs categories={categories} current={category?.slug} />
      {/* Sticky opaque toolbar under the header (a direct child of the page column, so it sticks through the grid). */}
      <div className="sticky top-16 z-30 -mx-5 mt-6 border-b border-border bg-surface px-5 py-3 sm:-mx-8 sm:px-8 lg:top-20 lg:-mx-12 lg:px-12">
        <CatalogueFilters key={catalogueHref(basePath, query)} basePath={basePath} query={query} facets={facets} />
      </div>

      {chips.length ? (
        <ul aria-label="Active filters" className="mt-8 flex flex-wrap items-center gap-2">
          {chips.map((chip) => (
            <li key={chip.key}>
              <Link
                href={chip.removeHref}
                className="inline-flex min-h-9 items-center gap-2 rounded-pill border border-border bg-surface-raised px-4 text-caption text-text transition-colors duration-300 hover:border-text"
                aria-label={`Remove filter: ${chip.label}`}
              >
                {chip.label}
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-2.5" fill="none">
                  <path d="m3 3 10 10m0-10L3 13" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              </Link>
            </li>
          ))}
          <li>
            <Link href={basePath} className="link-static ml-2 inline-flex min-h-6 items-center text-caption text-text">
              Clear all
            </Link>
          </li>
        </ul>
      ) : null}

      <div className="pt-10">
        {page.data.length === 0 ? (
          refined ? (
            <EmptyState
              title="No pieces match"
              description={query.q ? `We couldn't find anything for “${query.q}”. Try a different word or fewer filters.` : "Try removing a filter to see more of the collection."}
              action={
                <ButtonLink href={basePath} variant="secondary">
                  Clear filters
                </ButtonLink>
              }
            />
          ) : (
            <ProductGrid products={[]} />
          )
        ) : (
          <>
            <ProductGrid products={page.data} />
            {page.meta.nextCursor ? (
              <LoadMore key={catalogueHref(basePath, query)} query={query} category={category?.slug} initialCursor={page.meta.nextCursor} />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
