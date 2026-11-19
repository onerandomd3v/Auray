import type { MetadataRoute } from "next";
import { siteUrl } from "../lib/site-url";

/** Crawl the catalogue and content; keep private and transactional pages out of search. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/cart", "/checkout", "/receipt", "/saved", "/design-system"] }],
    sitemap: new URL("/sitemap.xml", siteUrl()).toString(),
  };
}
