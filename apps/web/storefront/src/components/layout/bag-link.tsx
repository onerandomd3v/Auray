"use client";

import Link from "next/link";
import { bagCount } from "../../lib/cart/bag";
import { useBag } from "../../lib/cart/store";
import { BagIcon } from "../ui/icons";

/** Bag icon with a live piece count. The count reads the browser bag, so it is 0 until hydration. */
export function BagLink({ className }: { className: string }) {
  const count = bagCount(useBag());
  return (
    <Link href="/cart" className={className} aria-label={`Bag, ${count} ${count === 1 ? "piece" : "pieces"}`}>
      <BagIcon />
      {count > 0 ? (
        <span
          aria-hidden="true"
          className="absolute right-1 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-pill bg-olive px-1 text-[0.625rem] leading-none tabular-nums text-ivory group-data-[tone=overlay]:bg-ivory group-data-[tone=overlay]:text-wine"
        >
          {count > 99 ? "99+" : count}
        </span>
      ) : null}
    </Link>
  );
}
