import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import { ArrowRight, Package, Tags } from "lucide-react";
import { AdminShell } from "../components/admin-shell";
import { ButtonLink } from "../components/button";
import { PageHeader } from "../components/page-header";

const tasks = [
  { title: "Products", href: "/products", icon: Package },
  { title: "Categories", href: "/categories", icon: Tags },
];

type ShellComponent = ComponentType<{ children: ReactNode }>;

export function AdminHomePage({ Shell = AdminShell }: { Shell?: ShellComponent } = {}) {
  return <Shell>
    <PageHeader eyebrow="Your store" title="Manage your catalogue" description="Choose a task to get started." actions={<ButtonLink href="/products/new"><Package aria-hidden="true" size={16} />Add product</ButtonLink>} />
    <nav aria-label="Catalogue management" className="border-y border-border">
      {tasks.map(({ title, href, icon: Icon }) => <Link key={href} href={href} className="group flex min-h-20 items-center gap-4 border-b border-border px-2 py-4 text-text no-underline last:border-b-0 hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text sm:gap-5 sm:px-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center border border-border-strong bg-surface-raised text-text"><Icon aria-hidden="true" size={19} strokeWidth={1.7} /></span>
        <span className="min-w-0 flex-1 text-small">{title}</span>
        <ArrowRight aria-hidden="true" className="shrink-0 text-text-muted transition-transform duration-300 ease-soft group-hover:translate-x-1" size={18} />
      </Link>)}
    </nav>
  </Shell>;
}
