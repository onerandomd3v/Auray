import type { MetadataRoute } from "next";
import { api } from "../lib/api";
import { siteUrl } from "../lib/site-url";

// Built from the live catalogue on request (never at build time), like the rest of the storefront.
export const dynamic = "force-dynamic";

/** Public pages, every active category and every published product. Search results are left out (noindex). */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const at = (path: string) => new URL(path, siteUrl()).toString();
  const entries: MetadataRoute.Sitemap = [
    { url: at("/"), changeFrequency: "weekly", priority: 1 },
    { url: at("/shop"), changeFrequency: "daily", priority: 0.9 },
    { url: at("/policies"), changeFrequency: "monthly", priority: 0.3 },
    { url: at("/support"), changeFrequency: "yearly", priority: 0.2 },
  ];
  try {
    const categories = await api().listCategories();
    for (const c of categories.data) entries.push({ url: at(`/shop/${c.slug}`), changeFrequency: "daily", priority: 0.8 });
    // Walk the opaque cursor; cap the walk so a bad cursor can never loop forever.
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const products = await api().listProducts({ limit: 100, cursor });
      for (const p of products.data) entries.push({ url: at(`/products/${p.slug}`), changeFrequency: "weekly", priority: 0.7 });
      if (!products.meta.nextCursor) break;
      cursor = products.meta.nextCursor;
    }
  } catch {
    // The API is unavailable: still serve the static pages rather than an error.
  }
  return entries;
}
