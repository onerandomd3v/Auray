"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, LayoutDashboard, Menu, Package, PanelsTopLeft, RotateCcw, Settings, ShoppingBag, Tags, Truck, UserRound, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { Button } from "./button";
import { SignOutControl } from "../auth/sign-out-control";
import { AdminSessionRefresh } from "../auth/admin-session-refresh";

const navigation: Array<{ label: string; href?: string; icon?: LucideIcon; openAi?: boolean; comingSoon?: boolean }> = [
  { label: "Dashboard", href: "/", icon: LayoutDashboard },
  { label: "Products", href: "/products", icon: Package },
  { label: "Categories", href: "/categories", icon: Tags },
  { label: "Orders", href: "/orders", icon: ShoppingBag },
  { label: "Customers", href: "/customers", icon: UserRound },
  { label: "Fulfilment", href: "/fulfilment", icon: Truck },
  { label: "Refunds", href: "/refunds", icon: RotateCcw },
  { label: "MCP", href: "/mcp", openAi: true },
  { label: "Contents", icon: PanelsTopLeft, comingSoon: true },
  { label: "Policies", href: "/policies", icon: FileText },
  { label: "Settings", href: "/settings", icon: Settings },
];

export function AdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/";
  return <><AdminSessionRefresh pathname={pathname} /><AdminShellView pathname={pathname}>{children}</AdminShellView></>;
}

/** The layout view is exported so its responsive keyboard behavior can be tested without a Next router. */
export function AdminShellView({ children, pathname }: { children: ReactNode; pathname: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstMenuLinkRef = useRef<HTMLAnchorElement>(null);
  const wasMenuOpen = useRef(false);
  const restoreFocusOnClose = useRef(false);

  useEffect(() => {
    if (menuOpen) {
      firstMenuLinkRef.current?.focus();
    } else if (wasMenuOpen.current && restoreFocusOnClose.current) {
      triggerRef.current?.focus();
    }
    wasMenuOpen.current = menuOpen;
    restoreFocusOnClose.current = false;
  }, [menuOpen]);

  function closeMenu(restoreFocus: boolean) {
    restoreFocusOnClose.current = restoreFocus;
    setMenuOpen(false);
  }

  return <div className="min-h-screen bg-surface text-body leading-relaxed text-text">
    <a className="fixed left-2 top-2 z-50 -translate-y-[160%] bg-surface px-3 py-2 text-text focus:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text" href="#main-content">Skip to content</a>
    <header className="sticky top-0 z-20 flex h-[76px] items-center justify-between border-b border-border bg-surface px-6 lg:hidden">
      <Link className="flex min-h-11 items-center gap-2" href="/" aria-label="Auray Admin home"><Image src="/logos/auray-mark-olive.svg" alt="" width={36} height={31.3} priority /><Image src="/logos/auray-wordmark-olive.svg" alt="auray" width={112} height={30.54} priority /></Link>
      <Button ref={triggerRef} variant="secondary" className="px-3" aria-expanded={menuOpen} aria-controls="mobile-menu" aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"} onClick={() => menuOpen ? closeMenu(true) : setMenuOpen(true)}>
        {menuOpen ? <X aria-hidden="true" size={17} /> : <Menu aria-hidden="true" size={17} />}
        <span>{menuOpen ? "Close" : "Menu"}</span>
      </Button>
    </header>
    <Sidebar pathname={pathname} />
    <MobileNavigation open={menuOpen} pathname={pathname} firstMenuLinkRef={firstMenuLinkRef} onNavigate={() => closeMenu(false)} onEscape={() => closeMenu(true)} />
    <div className="min-h-screen lg:ml-[240px]">
      <main id="main-content" className="mx-auto min-h-screen w-full max-w-page px-5 pb-14 pt-6 sm:px-8 md:pb-16 md:pt-8 lg:px-12 lg:pt-10">{children}</main>
    </div>
  </div>;
}

export function Sidebar({ pathname }: { pathname: string }) {
  return <aside className="fixed inset-y-0 left-0 z-10 hidden w-[240px] flex-col bg-action px-6 pb-5 pt-7 text-text-inverse lg:flex">
    <BrandLink />
    <nav aria-label="Main navigation"><NavigationLinks pathname={pathname} /></nav>
    <SignOutControl />
  </aside>;
}

export function MobileNavigation({ open, pathname, firstMenuLinkRef, onNavigate, onEscape }: {
  open: boolean;
  pathname: string;
  firstMenuLinkRef: RefObject<HTMLAnchorElement | null>;
  onNavigate: () => void;
  onEscape: () => void;
}) {
  return <aside id="mobile-menu" className={`fixed inset-x-0 top-[76px] z-40 max-h-[calc(100vh-76px)] overflow-y-auto bg-action px-6 py-3 text-text-inverse lg:hidden ${open ? "" : "hidden"}`} onKeyDown={(event) => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      onEscape();
    }
  }}>
    <nav aria-label="Main navigation"><NavigationLinks pathname={pathname} firstMenuLinkRef={firstMenuLinkRef} onNavigate={onNavigate} /></nav>
    <SignOutControl />
  </aside>;
}

function BrandLink() {
  return <Link className="-mx-4 mb-8 flex min-h-12 w-[calc(100%+32px)] items-center justify-center gap-2 px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ivory" href="/" aria-label="Auray Admin home"><Image src="/logos/auray-mark-ivory.svg" alt="" width={36} height={31.3} priority /><Image src="/logos/auray-wordmark-ivory.svg" alt="auray" width={112} height={30.54} priority /></Link>;
}

function NavigationLinks({ pathname, firstMenuLinkRef, onNavigate }: { pathname: string; firstMenuLinkRef?: RefObject<HTMLAnchorElement | null>; onNavigate?: () => void }) {
  return <ul className="m-0 grid list-none gap-1 p-0">
    {navigation.map((item, index) => {
      const active = Boolean(item.href && (item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`)));
      const Icon = item.icon;
      return <li key={item.label}>
        {item.comingSoon ? <div className="flex min-h-11 items-center gap-3 px-3 text-small text-text-inverse/70" aria-label="Contents, coming soon">
          {Icon && <Icon aria-hidden="true" size={17} strokeWidth={1.7} />}<span>Contents</span><span className="ml-auto border border-text-inverse/25 px-1.5 py-0.5 text-[10px] leading-none text-text-inverse/65">Coming soon</span>
        </div> : <Link ref={index === 0 ? firstMenuLinkRef : undefined} className={`flex min-h-11 items-center gap-3 px-3 text-small no-underline transition-colors duration-300 ease-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ivory ${active ? "bg-ivory text-wine" : "text-text-inverse hover:bg-text-inverse/10"}`} href={item.href!} aria-current={active ? "page" : undefined} onClick={onNavigate}>
          {item.openAi ? <span aria-hidden="true" className="h-[17px] w-[17px] shrink-0 bg-current" style={{ maskImage: "url('/logos/openai-knot.svg')", WebkitMaskImage: "url('/logos/openai-knot.svg')", maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat", maskSize: "contain", WebkitMaskSize: "contain" }} /> : Icon && <Icon aria-hidden="true" size={17} strokeWidth={1.7} />}<span>{item.label}</span>
        </Link>}
      </li>;
    })}
  </ul>;
}
