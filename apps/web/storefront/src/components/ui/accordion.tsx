import type { ReactNode } from "react";
import { cx } from "./cx";

type AccordionItem = { title: string; content: ReactNode; defaultOpen?: boolean };

/**
 * Hairline-divided disclosure list on native <details>: keyboard and screen-reader support built in,
 * and content stays in the page for search engines. Used for product details, care and policies.
 */
export function Accordion({ items, className }: { items: AccordionItem[]; className?: string }) {
  return (
    <div className={cx("border-t border-border", className)}>
      {items.map((item) => (
        <details key={item.title} open={item.defaultOpen} className="group border-b border-border">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-small text-text [&::-webkit-details-marker]:hidden">
            {item.title}
            <span aria-hidden="true" className="relative size-3">
              <span className="absolute left-0 top-1/2 h-px w-3 bg-current" />
              <span className="absolute left-1/2 top-0 h-3 w-px bg-current transition-transform duration-500 ease-soft group-open:scale-y-0" />
            </span>
          </summary>
          <div className="pb-6 pr-8 text-small text-text-muted">{item.content}</div>
        </details>
      ))}
    </div>
  );
}
