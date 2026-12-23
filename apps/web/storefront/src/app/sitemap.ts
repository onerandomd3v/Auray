import type { MetadataRoute } from "next";
import { api } from "../lib/api";
import { siteUrl } from "../lib/site-url";
import type { StorefrontApi } from "../lib/api/types";

// Built from the live catalogue on request (never at build time), like the rest of the storefront.
export const dynamic = "force-dynamic";
const MAX_PAGES = 50;

/** Public pages, every active category and every published product. Search results are left out (noindex). */
export async function buildSitemap(
  getApi: () => Pick<StorefrontApi, "listCategories" | "listProducts"> = api,
  origin: string = siteUrl().toString(),
): Promise<MetadataRoute.Sitemap> {
  const at = (path: string) => new URL(path, origin).toString();
  const entries: MetadataRoute.Sitemap = [
    { url: at("/"), changeFrequency: "weekly", priority: 1 },
    { url: at("/shop"), changeFrequency: "daily", priority: 0.9 },
    { url: at("/policies"), changeFrequency: "monthly", priority: 0.3 },
    ...["terms-and-conditions", "returns-and-refund", "shipping-and-delivery", "privacy", "cookies"]
      .map((slug) => ({ url: at(`/policies/${slug}`), changeFrequency: "monthly" as const, priority: 0.2 })),
    { url: at("/support"), changeFrequency: "yearly", priority: 0.2 },
  ];
  try {
    const storefront = getApi();
    // Walk opaque cursors with a page cap and cycle check so malformed API responses cannot loop forever.
    let categoryCursor: string | undefined;
    const seenCategoryCursors = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const categories = await storefront.listCategories({ limit: 100, cursor: categoryCursor });
      for (const category of categories.data) entries.push({ url: at(`/shop/${category.slug}`), changeFrequency: "daily", priority: 0.8 });
      const nextCursor = categories.meta.nextCursor;
      if (!nextCursor || seenCategoryCursors.has(nextCursor)) break;
      seenCategoryCursors.add(nextCursor);
      categoryCursor = nextCursor;
    }

    let productCursor: string | undefined;
    const seenProductCursors = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const products = await storefront.listProducts({ limit: 100, cursor: productCursor });
      for (const p of products.data) entries.push({ url: at(`/products/${p.slug}`), changeFrequency: "weekly", priority: 0.7 });
      const nextCursor = products.meta.nextCursor;
      if (!nextCursor || seenProductCursors.has(nextCursor)) break;
      seenProductCursors.add(nextCursor);
      productCursor = nextCursor;
    }
  } catch {
    // The API is unavailable: still serve the static pages rather than an error.
  }
  return entries;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildSitemap();
}
