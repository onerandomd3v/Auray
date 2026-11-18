import { ApiError } from "../api/errors";
import type { Product, StorefrontApi } from "../api/types";
import { sanitizeBag, type BagLine } from "./bag";

export type BagItemStatus =
  /** Priced by the API and ready for checkout. */
  | "available"
  /** The variant exists but is out of stock (or the API refused it at preview). */
  | "sold_out"
  /** The product or variant no longer exists. */
  | "removed";

export type BagItemView = {
  variantId: string;
  productSlug: string;
  quantity: number;
  status: BagItemStatus;
  name: string | null;
  image: { url: string; alt: string } | null;
  colour: string | null;
  size: string | null;
  /** From the API preview only; null for lines that are not available. */
  unitPriceKobo: number | null;
  lineTotalKobo: number | null;
};

export type BagView = {
  items: BagItemView[];
  /** Server total for the available lines; null when nothing is available. */
  productTotalKobo: number | null;
  deliveryDisclosure: string | null;
  /** True when one or more lines must be removed before checkout. */
  hasUnavailable: boolean;
};

/**
 * Rebuilds the bag from authoritative data:
 * 1. Each product is fetched again for its current name, image, variants and stock.
 * 2. Lines that are still in stock are priced by `previewCheckout`. Prices from the browser are never used.
 * 3. If stock changes between the two calls, the API answers 409 AVAILABILITY_CHANGED; those lines are marked
 *    sold out and the rest are priced again (once).
 * Other API errors (rate limits, outages) are thrown for the caller to show.
 */
export async function refreshBag(api: StorefrontApi, input: unknown): Promise<BagView> {
  const lines = sanitizeBag(input);
  const slugs = [...new Set(lines.map((l) => l.productSlug))];
  const products = new Map<string, Product | null>(
    await Promise.all(slugs.map(async (slug) => [slug, await api.getProduct(slug)] as const)),
  );

  const items: BagItemView[] = lines.map((line) => describe(line, products.get(line.productSlug) ?? null));
  let priced = items.filter((i) => i.status === "available");
  let preview = null;

  for (let attempt = 0; attempt < 2 && priced.length > 0; attempt++) {
    try {
      preview = await api.previewCheckout(priced.map(({ variantId, quantity }) => ({ variantId, quantity })));
      break;
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "AVAILABILITY_CHANGED" || attempt === 1) throw error;
      const refused = new Set(error.fieldErrors.map((f) => f.variantId?.toLowerCase()).filter(Boolean));
      if (refused.size === 0) throw error;
      for (const item of items) if (refused.has(item.variantId)) item.status = "sold_out";
      priced = items.filter((i) => i.status === "available");
    }
  }

  if (preview) {
    const byVariant = new Map(preview.items.map((p) => [p.variantId.toLowerCase(), p]));
    for (const item of items) {
      const p = byVariant.get(item.variantId);
      if (item.status === "available" && p) {
        item.unitPriceKobo = p.unitPrice.amountKobo;
        item.lineTotalKobo = p.lineTotal.amountKobo;
      } else if (item.status === "available") {
        // The API did not price this line: treat it as unavailable rather than guess a price.
        item.status = "sold_out";
      }
    }
  }

  return {
    items,
    productTotalKobo: preview && items.some((i) => i.status === "available") ? preview.productTotal.amountKobo : null,
    deliveryDisclosure: preview?.deliveryDisclosure ?? null,
    hasUnavailable: items.some((i) => i.status !== "available"),
  };
}

function describe(line: BagLine, product: Product | null): BagItemView {
  const base = { ...line, unitPriceKobo: null, lineTotalKobo: null };
  const variant = product?.variants.find((v) => v.id.toLowerCase() === line.variantId);
  if (!product || !variant) {
    return { ...base, status: "removed", name: product?.name ?? null, image: null, colour: null, size: null };
  }
  const image = [...product.images].sort((a, b) => a.position - b.position)[0];
  return {
    ...base,
    status: variant.availability.status === "in_stock" ? "available" : "sold_out",
    name: product.name,
    image: image ? { url: image.url, alt: image.altText } : null,
    colour: variant.color,
    size: variant.size,
  };
}
