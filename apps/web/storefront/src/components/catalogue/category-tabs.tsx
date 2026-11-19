import Link from "next/link";
import type { Category } from "../../lib/api/types";

/** Category links as pill tabs; the current one is filled. Scrolls horizontally on mobile. */
export function CategoryTabs({ categories, current }: { categories: Category[]; current?: string }) {
  const tabs = [{ href: "/shop", label: "All", active: !current }, ...categories.map((c) => ({ href: `/shop/${c.slug}`, label: c.name, active: c.slug === current }))];
  return (
    <nav aria-label="Categories" className="-mx-5 overflow-x-auto px-5 [mask-image:linear-gradient(to_right,black_85%,transparent)] [scrollbar-width:none] sm:mx-0 sm:px-0 sm:[mask-image:none] [&::-webkit-scrollbar]:hidden">
      <ul className="flex min-w-max gap-2">
        {tabs.map((t) => (
          <li key={t.href}>
            <Link
              href={t.href}
              aria-current={t.active ? "page" : undefined}
              className="inline-flex h-10 items-center rounded-pill border border-border px-5 text-small text-text-muted transition-colors duration-300 ease-soft hover:border-text hover:text-text aria-[current=page]:border-text aria-[current=page]:bg-text aria-[current=page]:text-text-inverse"
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
