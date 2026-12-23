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
  { href: "/policies", label: "Legal and Policies" },
  { href: "/policies/terms-and-conditions", label: "Terms and Conditions" },
  { href: "/policies/returns-and-refund", label: "Returns and Refunds" },
  { href: "/policies/shipping-and-delivery", label: "Shipping and Delivery" },
  { href: "/policies/privacy", label: "Privacy" },
  { href: "/policies/cookies", label: "Cookies" },
  { href: "/support", label: "Support" },
];

export const customerOrdersLink: NavLink = { href: "/orders", label: "My Orders" };
