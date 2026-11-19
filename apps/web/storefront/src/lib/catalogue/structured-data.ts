import type { Product } from "../api/types";

/**
 * schema.org Product JSON-LD for search engines. Prices come from the API in integer kobo and are
 * formatted as naira strings; availability mirrors the per-variant stock flags.
 */
export function productJsonLd(product: Product, url: string) {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description ?? undefined,
    image: product.images.map((i) => i.url),
    category: product.category.name,
    brand: { "@type": "Brand", name: "Auray" },
    offers: product.variants.map((v) => ({
      "@type": "Offer",
      sku: v.id,
      price: (v.price.amountKobo / 100).toFixed(2),
      priceCurrency: v.price.currency,
      availability: v.availability.status === "in_stock" ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      url,
    })),
  };
}

/** Serialises JSON-LD safely for a <script> tag (prevents "</script>" injection from product text). */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
