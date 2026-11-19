import Link from "next/link";
import { BagIcon, BookmarkIcon, SearchIcon } from "../ui/icons";
import { Logo } from "../ui/logo";
import type { NavLink } from "../../lib/navigation";
import { HeaderFrame } from "./header-frame";
import { MobileMenu } from "./mobile-menu";

type SiteHeaderProps = { shop: NavLink[]; help: NavLink[]; bagCount?: number };

// No display utility here, so callers can choose `inline-flex` or `hidden sm:inline-flex` without clashes.
const utility = "eyebrow link-draw min-h-11 items-center whitespace-nowrap";
// 44px hit area around a 20px hairline icon.
const icon = "relative inline-flex size-11 items-center justify-center transition-opacity duration-300 hover:opacity-60";

/**
 * Three-zone header: shop navigation · centred wordmark · Search, saved pieces and bag.
 * Mobile: Menu · wordmark · icons. The bag count arrives with the cart (COD-398).
 */
export function SiteHeader({ shop, help, bagCount = 0 }: SiteHeaderProps) {
  return (
    <HeaderFrame>
      <div className="mx-auto grid h-16 max-w-page grid-cols-[1fr_auto_1fr] items-center gap-6 px-5 sm:px-8 lg:h-20 lg:px-12">
        <div className="flex items-center">
          <div className="lg:hidden">
            <MobileMenu shop={shop} help={help} />
          </div>
          <nav aria-label="Main" className="hidden lg:block">
            <ul className="flex items-center gap-7">
              {shop.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className={`${utility} inline-flex`}>
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <Link
          href="/"
          aria-label="Auray home"
          className="flex justify-center text-olive transition-colors duration-700 ease-soft group-data-[tone=overlay]:text-ivory"
        >
          <span className="flex lg:hidden">
            <Logo variant="wordmark" width={112} label="auray" />
          </span>
          <span className="hidden lg:flex">
            <Logo variant="wordmark" width={136} label="auray" />
          </span>
        </Link>
        <div className="flex items-center justify-end gap-2 sm:gap-4">
          <Link href="/shop#search" className={`${utility} mr-3 hidden lg:inline-flex`}>
            Search
          </Link>
          <Link href="/shop#search" className={`${icon} lg:hidden`} aria-label="Search">
            <SearchIcon />
          </Link>
          <Link href="/saved" className={icon} aria-label="Saved pieces">
            <BookmarkIcon />
          </Link>
          <Link href="/cart" className={icon} aria-label={`Bag, ${bagCount} ${bagCount === 1 ? "item" : "items"}`}>
            <BagIcon />
            {bagCount > 0 ? (
              <span aria-hidden="true" className="absolute right-1.5 top-1.5 text-[0.625rem] leading-none tabular-nums">
                {bagCount}
              </span>
            ) : null}
          </Link>
        </div>
      </div>
    </HeaderFrame>
  );
}
