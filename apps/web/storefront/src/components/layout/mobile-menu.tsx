"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { NavLink } from "../../lib/navigation";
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
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} className="eyebrow inline-flex min-h-11 items-center">
        Menu
      </button>
      <dialog
        ref={ref}
        onClose={() => setOpen(false)}
        aria-labelledby={titleId}
        className="m-0 h-dvh max-h-none w-screen max-w-none bg-surface p-0 text-text backdrop:bg-transparent open:animate-[fade-in_400ms_var(--ease-soft)_both]"
      >
        <div className="flex h-full flex-col">
          <div className="grid h-16 grid-cols-[1fr_auto_1fr] items-center border-b border-border px-5 sm:px-8">
            <h2 id={titleId} className="sr-only">
              Menu
            </h2>
            <button type="button" onClick={() => setOpen(false)} className="eyebrow inline-flex min-h-11 items-center justify-self-start">
              Close
            </button>
            <Logo variant="wordmark" width={112} className="text-olive" />
            <span />
          </div>
          <nav aria-label="Main" className="flex-1 overflow-y-auto px-5 pt-12 sm:px-8">
            <ul className="flex flex-col gap-3">
              {shop.map((link, i) => (
                <li key={link.href} className={open ? "animate-fade-up" : undefined} style={{ animationDelay: `${120 + i * 70}ms` }}>
                  <Link
                    href={link.href}
                    onClick={() => setOpen(false)}
                    aria-current={pathname === link.href ? "page" : undefined}
                    className="font-display text-display-sm text-text aria-[current=page]:text-olive"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <ul className="flex flex-col gap-4 border-t border-border px-5 py-8 sm:px-8">
            {help.map((link) => (
              <li key={link.href}>
                <Link href={link.href} onClick={() => setOpen(false)} className="eyebrow link-draw">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </dialog>
    </>
  );
}
