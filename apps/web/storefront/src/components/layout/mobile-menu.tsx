"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { NavLink } from "../../lib/navigation";
import { BagIcon, BookmarkIcon, CloseIcon, MenuIcon, SearchIcon } from "../ui/icons";
import { Logo } from "../ui/logo";

/** Full-screen navigation for small screens on the native <dialog>, with staggered link reveals. */
export function MobileMenu({ shop, help }: { shop: NavLink[]; help: NavLink[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pathname = usePathname();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => setOpen(false), [pathname]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Menu"
        className="inline-flex size-11 items-center justify-center transition-opacity duration-300 hover:opacity-60"
      >
        <MenuIcon />
      </button>
      <dialog
        ref={ref}
        onClose={() => setOpen(false)}
        aria-labelledby={titleId}
        className="m-0 h-dvh max-h-none w-screen max-w-none bg-surface p-0 text-text backdrop:bg-transparent open:animate-[fade-in_400ms_var(--ease-soft)_both]"
      >
        <div className="flex h-full flex-col">
          {/* Mirrors the header: same height, same centred wordmark, so opening the menu does not jump. */}
          <div className="grid h-16 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border px-3 sm:px-6">
            <h2 id={titleId} className="sr-only">
              Menu
            </h2>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close menu"
              className="inline-flex size-11 items-center justify-center justify-self-start transition-opacity duration-300 hover:opacity-60"
            >
              <CloseIcon />
            </button>
            <Logo variant="wordmark" width={112} className="text-olive" />
            <Link
              href="/cart"
              onClick={() => setOpen(false)}
              aria-label="Bag"
              className="inline-flex size-11 items-center justify-center justify-self-end transition-opacity duration-300 hover:opacity-60"
            >
              <BagIcon />
            </Link>
          </div>
          <nav aria-label="Main" className="flex-1 overflow-y-auto px-5 pt-12 sm:px-8">
            <ul className="flex flex-col gap-3">
              {shop.map((link, i) => (
                <li key={link.href} className={open ? "animate-fade-up" : undefined} style={{ animationDelay: `${120 + i * 70}ms` }}>
                  <Link
                    href={link.href}
                    onClick={() => setOpen(false)}
                    aria-current={pathname === link.href ? "page" : undefined}
                    className="font-display text-display-md text-text aria-[current=page]:text-olive"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="flex flex-col gap-6 border-t border-border px-5 py-8 sm:px-8">
            <div className="flex gap-3">
              <Link href="/shop#search" onClick={() => setOpen(false)} className="inline-flex h-11 items-center gap-2 rounded-pill border border-border px-5 text-small text-text">
                <SearchIcon width={16} height={16} />
                Search
              </Link>
              <Link href="/saved" onClick={() => setOpen(false)} className="inline-flex h-11 items-center gap-2 rounded-pill border border-border px-5 text-small text-text">
                <BookmarkIcon width={16} height={16} />
                Saved
              </Link>
            </div>
            <ul className="flex flex-wrap gap-x-6 gap-y-2">
              {help.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} onClick={() => setOpen(false)} className="eyebrow link-draw inline-flex min-h-6 items-center">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </dialog>
    </>
  );
}
