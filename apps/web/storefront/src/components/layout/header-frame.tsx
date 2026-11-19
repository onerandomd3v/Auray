"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Sticky header wrapper with two states, never see-through in between:
 * - "overlay": only at the very top of a page with a full-bleed `#hero`. Clear, ivory type over the photograph.
 * - "solid": as soon as the page scrolls (or on pages without a hero). Opaque ivory, a hairline and a soft shadow,
 *   so nothing scrolls visibly behind the navigation.
 * A zero-height sentinel above the header drives the switch through IntersectionObserver (no scroll listener).
 */
export function HeaderFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const sentinel = useRef<HTMLDivElement>(null);
  const [atTop, setAtTop] = useState(true);
  // Until the DOM is checked, assume only the home page has a hero, so server HTML matches and nothing flashes.
  const [heroOnPage, setHeroOnPage] = useState<boolean | null>(null);
  const hasHero = heroOnPage ?? pathname === "/";

  useEffect(() => {
    setHeroOnPage(Boolean(document.getElementById("hero")));
    const el = sentinel.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setAtTop(entry.isIntersecting), { threshold: 0 });
    observer.observe(el);
    return () => observer.disconnect();
  }, [pathname]);

  const tone = hasHero && atTop ? "overlay" : "solid";

  return (
    <>
      <div ref={sentinel} aria-hidden="true" className="h-px" />
      <header
        data-tone={tone}
        className="group sticky top-0 z-40 -mt-px border-b print:hidden border-border bg-surface text-text shadow-[0_12px_32px_-28px_rgb(102_0_51/0.45)] transition-[background-color,border-color,box-shadow,color] duration-500 ease-soft data-[tone=overlay]:border-transparent data-[tone=overlay]:bg-transparent data-[tone=overlay]:text-ivory data-[tone=overlay]:shadow-none"
      >
        {children}
      </header>
    </>
  );
}
