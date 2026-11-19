"use server";

import { api } from "../../../lib/api";
import type { Page, Product } from "../../../lib/api/types";
import { parseCatalogueQuery, toProductQuery, type CatalogueQuery } from "../../../lib/catalogue/query";

/**
 * Loads the next catalogue page. Arguments arrive from the browser, so they are re-parsed with the
 * same limits as the URL; the cursor stays opaque and is passed through unchanged.
 */
export async function loadMoreProducts(
  query: CatalogueQuery,
  category: string | undefined,
  cursor: string,
): Promise<Page<Product>> {
  if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 512) {
    return { data: [], meta: { nextCursor: null } };
  }
  const safe = parseCatalogueQuery({
    q: query?.q,
    size: query?.size,
    color: query?.color,
    inStock: query?.inStock ? "true" : undefined,
    sort: query?.sort,
  });
  const safeCategory = typeof category === "string" && /^[a-z0-9-]{1,160}$/.test(category) ? category : undefined;
  return api().listProducts({ ...toProductQuery(safe, safeCategory), cursor });
}
