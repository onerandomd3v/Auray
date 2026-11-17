const DEV_ORIGIN = "http://localhost:3000";

let warned = false;

/**
 * Public storefront origin for absolute URLs (Open Graph images, canonical links).
 * NEXT_PUBLIC_SITE_URL is required in production. Without it, share previews would point at localhost,
 * so production builds and servers log a warning until it is set.
 */
export function siteUrl(env: Record<string, string | undefined> = process.env): URL {
  const configured = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) return new URL(configured);
  if (env.NODE_ENV === "production" && !warned) {
    warned = true;
    console.warn("NEXT_PUBLIC_SITE_URL is not set: social preview URLs will use localhost. Set it to the public storefront origin.");
  }
  return new URL(DEV_ORIGIN);
}
