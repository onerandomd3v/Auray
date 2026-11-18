"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

/**
 * Sticky header wrapper. On pages with a full-bleed `#hero` it starts transparent with ivory type
 * and turns solid ivory (with a hairline) once the hero scrolls under it. Uses IntersectionObserver,
 * never a scroll listener. Children style themselves with `group-data-[tone=overlay]:` variants.
 */
export function HeaderFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [overlay, setOverlay] = useState(false);

  useEffect(() => {
    const hero = document.getElementById("hero");
    if (!hero) {
      setOverlay(false);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setOverlay(entry.isIntersecting), {
      rootMargin: "-80px 0px 0px 0px",
      threshold: 0,
    });
    observer.observe(hero);
    return () => observer.disconnect();
  }, [pathname]);

  return (
    <header
      data-tone={overlay ? "overlay" : "solid"}
      className="group sticky top-0 z-40 border-b border-border bg-surface/95 text-text backdrop-blur-sm transition-[background-color,border-color,color] duration-700 ease-soft data-[tone=overlay]:border-transparent data-[tone=overlay]:bg-transparent data-[tone=overlay]:text-ivory data-[tone=overlay]:backdrop-blur-none"
    >
      {children}
    </header>
  );
}
