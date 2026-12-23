import Link from "next/link";
import { Logo } from "../ui/logo";
import type { StoreInfo } from "../../lib/api/types";
import type { NavLink } from "../../lib/navigation";

type SiteFooterProps = { shop: NavLink[]; help: NavLink[]; store: StoreInfo | null };

// Ivory at 90% or more keeps small text at or above 4.5:1 on olive (70% was 3.7:1).
const heading = "eyebrow text-ivory/90";
const link = "link-draw text-small text-ivory focus-visible:outline-ivory inline-flex min-h-6 items-center";

/**
 * Olive footer: small link columns, then the full-width wordmark as the sign-off.
 * Contact details come only from owner-managed store information; none are hard-coded.
 */
export function SiteFooter({ shop, help, store }: SiteFooterProps) {
  const contacts = [
    store?.supportEmail ? { label: store.supportEmail, href: `mailto:${store.supportEmail}` } : null,
    store?.supportPhone ? { label: store.supportPhone, href: `tel:${store.supportPhone.replace(/\s/g, "")}` } : null,
    store?.whatsapp ? { label: `WhatsApp ${store.whatsapp}`, href: `https://wa.me/${store.whatsapp.replace(/\D/g, "")}` } : null,
  ].filter((c): c is { label: string; href: string } => c !== null);

  return (
    <footer className="bg-surface-brand text-ivory print:hidden">
      <div className="mx-auto max-w-page px-5 pt-14 sm:px-8 sm:pt-20 lg:px-12 lg:pt-28">
        {/* Phones: the statement full width, Shop and Help side by side, Contact full width. */}
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 sm:gap-12 lg:grid-cols-[2fr_1fr_1fr_1fr]">
          <div className="col-span-2 flex max-w-sm flex-col gap-4 lg:col-span-1">
            <p className="font-display text-title">Timeless. Versatile. You</p>
            <p className="text-small text-ivory/90">
              Website prices cover products only. Delivery is arranged after purchase, quoted and paid separately.
            </p>
          </div>
          <nav aria-label="Shop">
            <h2 className={heading}>Shop</h2>
            <ul className="mt-5 flex flex-col gap-3">
              {shop.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className={link}>
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <nav aria-label="Help">
            <h2 className={heading}>Help</h2>
            <ul className="mt-5 flex flex-col gap-3">
              {help.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className={link}>
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="col-span-2 lg:col-span-1">
            <h2 className={heading}>Contact</h2>
            <ul className="mt-5 flex flex-col gap-3">
              {contacts.map((c) => (
                <li key={c.href}>
                  <a href={c.href} className={link}>
                    {c.label}
                  </a>
                </li>
              ))}
              {store?.supportHours ? <li className="text-small text-ivory/90">{store.supportHours}</li> : null}
              {store?.businessAddress ? <li className="max-w-xs text-small text-ivory/90">{store.businessAddress}</li> : null}
              {contacts.length === 0 ? (
                <li>
                  <Link href="/support" className={link}>
                    How to reach us
                  </Link>
                </li>
              ) : null}
            </ul>
          </div>
        </div>
        <Logo variant="wordmark" width="fluid" className="mb-8 mt-20 text-ivory lg:mb-12 lg:mt-28" label="auray" />
        <div className="flex flex-col gap-2 border-t border-ivory/20 py-6 text-caption text-ivory/90 sm:flex-row sm:justify-between">
          <p>© {new Date().getFullYear()} Auray. All rights reserved.</p>
          <p>Prices are in Nigerian naira (₦).</p>
        </div>
      </div>
    </footer>
  );
}
