import type { ReactNode } from "react";
import { SiteShell } from "../../components/layout/site-shell";
import { assertApiConfigured } from "../../lib/api/config";

// Every storefront page reads the live API (the shell lists categories and store details), so pages render
// per request and never bake build-time data into static HTML. API reads are still cached by the fetch
// layer (lib/api/http.ts: categories 5 min, products 60 s, current policy always fresh).
export const dynamic = "force-dynamic";

export default function SiteLayout({ children }: { children: ReactNode }) {
  assertApiConfigured();
  return <SiteShell>{children}</SiteShell>;
}
