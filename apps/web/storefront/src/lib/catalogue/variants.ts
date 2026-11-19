import type { Product, Variant } from "../api/types";

const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL", "ONE SIZE"];

/** Orders apparel sizes naturally (XS, S, M, L, XL), then numeric sizes, then anything else. */
export function sortSizes(sizes: string[]): string[] {
  const rank = (s: string) => {
    const i = SIZE_ORDER.indexOf(s.toUpperCase());
    if (i >= 0) return i;
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? 100 + n : 1000;
  };
  return [...new Set(sizes)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

const inStock = (v: Variant) => v.availability.status === "in_stock";

export type ColourOption = { value: string; label: string; swatch?: string; disabled: boolean };
export type SizeOption = { value: string; label: string; disabled: boolean };

/** Colours in first-seen order; a colour is unavailable only when every size in it is sold out. */
export function colourOptions(product: Product): ColourOption[] {
  const seen = new Map<string, Variant[]>();
  for (const v of product.variants) seen.set(v.color, [...(seen.get(v.color) ?? []), v]);
  return [...seen].map(([color, variants]) => ({
    value: color,
    label: color,
    swatch: variants[0].colorCode ?? undefined,
    disabled: !variants.some(inStock),
  }));
}

/** Sizes for the chosen colour (or any colour); a size is unavailable when no matching variant is in stock. */
export function sizeOptions(product: Product, colour?: string): SizeOption[] {
  const pool = colour ? product.variants.filter((v) => v.color === colour) : product.variants;
  return sortSizes(pool.map((v) => v.size)).map((size) => ({
    value: size,
    label: size,
    disabled: !pool.some((v) => v.size === size && inStock(v)),
  }));
}

export function resolveVariant(product: Product, colour?: string, size?: string): Variant | undefined {
  if (!colour || !size) return undefined;
  return product.variants.find((v) => v.color === colour && v.size === size);
}

/**
 * Initial selection: the first colour with stock. The size is preselected only when there is a
 * single size, so customers always choose a size deliberately.
 */
export function defaultSelection(product: Product): { colour?: string; size?: string } {
  const colour = (product.variants.find(inStock) ?? product.variants[0])?.color;
  const sizes = sizeOptions(product, colour);
  const onlySize = sizes.length === 1 && !sizes[0].disabled ? sizes[0].value : undefined;
  return { colour, size: onlySize };
}

export function priceRange(product: Product): { min: number; max: number } {
  const prices = product.variants.map((v) => v.price.amountKobo);
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

export const isSoldOut = (product: Product) => !product.variants.some(inStock);

/** Facets for the filter bar, derived from a product list (the contract exposes no facet endpoint). */
export function facetsFrom(products: Product[]): { sizes: string[]; colours: Array<{ value: string; swatch?: string }> } {
  const colours = new Map<string, string | undefined>();
  for (const v of products.flatMap((p) => p.variants)) if (!colours.has(v.color)) colours.set(v.color, v.colorCode ?? undefined);
  return {
    sizes: sortSizes(products.flatMap((p) => p.variants.map((v) => v.size))),
    colours: [...colours].map(([value, swatch]) => ({ value, swatch })).sort((a, b) => a.value.localeCompare(b.value)),
  };
}
