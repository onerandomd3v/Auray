import type { ReactNode } from "react";
import { api } from "../../lib/api";
import { helpLinks, shopLinks } from "../../lib/navigation";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import { DeliveryAnnouncement } from "./delivery-announcement";

/** Skip link, announcement bar, header, main landmark and footer shared by every public page. */
export async function SiteShell({ children }: { children: ReactNode }) {
  // API read failures degrade the navigation shell to static links. The (site) layout separately asserts
  // that production has a live API origin configured; page-level data calls still fail on API errors.
  const [categories, store] = await Promise.all([
    Promise.resolve()
      .then(() => api().listCategories())
      .then((page) => page.data)
      .catch(() => []),
    Promise.resolve()
      .then(() => api().getStoreInfo())
      .catch(() => null),
  ]);
  const shop = shopLinks(categories);
  const customerOrdersEnabled = process.env.CUSTOMER_AUTH_ENABLED === "true" && process.env.CUSTOMER_ORDER_ACCESS_ENABLED === "true";

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="eyebrow sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:bg-surface-raised focus:px-5 focus:py-4 focus:text-text focus:shadow-overlay"
      >
        Skip to content
      </a>
      <DeliveryAnnouncement />
      <SiteHeader shop={shop} help={helpLinks} customerOrdersEnabled={customerOrdersEnabled} />
      <main id="main" tabIndex={-1} className="flex-1 focus:outline-none">
        {children}
      </main>
      <SiteFooter shop={shop} help={helpLinks} store={store} />
    </div>
  );
}
