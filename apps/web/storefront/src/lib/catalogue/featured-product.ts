import type { Product } from "../api/types";

/** The product page is already ordered by publication recency; an empty result has no promotion. */
export function featuredProduct(products: readonly Product[]): Product | null {
  return products[0] ?? null;
}
