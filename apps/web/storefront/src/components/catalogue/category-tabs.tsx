import Link from "next/link";
import type { Category } from "../../lib/api/types";

/** Category links as small text tabs; the current one is underlined. Scrolls horizontally on mobile. */
export function CategoryTabs({ categories, current }: { categories: Category[]; current?: string }) {
  const tabs = [{ href: "/shop", label: "All", active: !current }, ...categories.map((c) => ({ href: `/shop/${c.slug}`, label: c.name, active: c.slug === current }))];
  return (
    <nav aria-label="Categories" className="-mx-5 overflow-x-auto px-5 sm:mx-0 sm:px-0">
      <ul className="flex min-w-max justify-center gap-8 border-b border-border pb-4">
        {tabs.map((t) => (
          <li key={t.href}>
            <Link href={t.href} aria-current={t.active ? "page" : undefined} className="eyebrow link-draw text-text-muted aria-[current=page]:text-text inline-flex min-h-6 items-center">
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
