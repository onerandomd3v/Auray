import Link from "next/link";
import type { Category } from "../../lib/api/types";

/** Primary categories are shown alone until selected; their subcategory pills then appear beside the parent pill. */
export function CategoryTabs({ categories, current }: { categories: Category[]; current?: string }) {
  const selected = categories.find((category) => category.slug === current);
  const selectedPath: Category[] = [];
  let pathCategory = selected;
  while (pathCategory && !selectedPath.some((category) => category.slug === pathCategory?.slug)) {
    selectedPath.unshift(pathCategory);
    pathCategory = pathCategory.parentSlug ? categories.find((category) => category.slug === pathCategory?.parentSlug) : undefined;
  }
  const rootCategory = selectedPath[0];
  const parentsToShow = selected ? (selected.parentSlug ? selectedPath.slice(0, -1) : [selected]) : [];
  const primaryCategories = [
    { href: "/shop", label: "All", active: !current },
    ...categories.filter((category) => category.parentSlug === null).map((category) => ({ href: `/shop/${category.slug}`, label: category.name, active: category.slug === current })),
  ];
  const controlClass = "inline-flex h-10 shrink-0 items-center gap-2 border px-5 text-small no-underline transition-colors duration-300 ease-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text";
  const inactiveControlClass = `${controlClass} border-border text-text-muted hover:border-text hover:text-text`;
  const primaryActiveClass = `${controlClass} rounded-pill border-text bg-text text-text-inverse`;
  const subcategoryInactiveClass = `${inactiveControlClass} rounded-[4px]`;
  const subcategoryActiveClass = `${controlClass} rounded-[4px] border-olive bg-olive text-ivory`;

  return (
    <nav aria-label="Categories" className="-mx-5 px-5 sm:mx-0 sm:px-0">
      {rootCategory ? <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Link
          href="/shop"
          aria-label="Return to all primary categories"
          className={`${primaryActiveClass} pl-3`}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none">
            <path d="m4 4 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.4" />
          </svg>
          <span className="sr-only">Selected primary category: </span>All {rootCategory.name}
        </Link>
        {current === rootCategory.slug && <span aria-current="page" className="sr-only">{rootCategory.name}</span>}
        {current && current !== rootCategory.slug && <Link href={`/shop/${rootCategory.slug}`} aria-label={`View all ${rootCategory.name} products`} className="inline-flex min-h-10 shrink-0 items-center px-2 text-small text-text-muted underline underline-offset-4 hover:text-text">{rootCategory.name}</Link>}
        {parentsToShow.map((parent) => {
          const children = categories.filter((category) => category.parentSlug === parent.slug);
          if (!children.length) return null;
          return <div key={parent.slug} className="flex min-w-0 flex-1 basis-full items-center gap-2 sm:basis-auto">
            <span aria-hidden="true" className="flex shrink-0 flex-col items-center gap-1 py-1">
              <span className="size-1 rounded-full bg-text-muted" />
              <span className="size-1 rounded-full bg-text-muted" />
            </span>
            <div role="group" aria-label={`${parent.name} subcategories`} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <ul className="flex w-max min-w-full list-none gap-2 p-0">
                {children.map((category) => (
                  <li key={category.slug}>
                    <Link
                      href={`/shop/${category.slug}`}
                      aria-current={category.slug === current ? "page" : undefined}
                      className={category.slug === current ? subcategoryActiveClass : subcategoryInactiveClass}
                    >
                      {category.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </div>;
        })}
      </div> : <div className="overflow-x-auto [mask-image:linear-gradient(to_right,black_85%,transparent)] [scrollbar-width:none] sm:[mask-image:none] [&::-webkit-scrollbar]:hidden">
        <ul className="flex w-max min-w-full list-none gap-2 p-0">
          {primaryCategories.map((category) => (
            <li key={category.href}>
            <Link
                href={category.href}
                aria-current={category.active ? "page" : undefined}
                className={category.active ? primaryActiveClass : `${inactiveControlClass} rounded-pill`}
            >
                {category.label}
            </Link>
            </li>
          ))}
        </ul>
      </div>}
    </nav>
  );
}
