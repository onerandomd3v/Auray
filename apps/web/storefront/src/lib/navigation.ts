import type { Category } from "./api/types";

export type NavLink = { href: string; label: string };

/** Primary navigation: all products, then top-level categories in API order. */
export function shopLinks(categories: Category[]): NavLink[] {
  return [
    { href: "/shop", label: "Shop all" },
    ...categories.filter((c) => c.parentSlug === null).map((c) => ({ href: `/shop/${c.slug}`, label: c.name })),
  ];
}

export const helpLinks: NavLink[] = [
  { href: "/policies", label: "Business Policies" },
  { href: "/support", label: "Support" },
];

export const customerOrdersLink: NavLink = { href: "/orders", label: "My Orders" };
