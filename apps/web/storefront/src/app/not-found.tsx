import type { Metadata } from "next";
import { NotFoundContent } from "../components/layout/not-found-content";
import { SiteShell } from "../components/layout/site-shell";

export const metadata: Metadata = { title: "Page not found" };

/** Unmatched URLs render outside the (site) layout, so this page brings its own shell. */
export default function NotFound() {
  return (
    <SiteShell>
      <NotFoundContent />
    </SiteShell>
  );
}
