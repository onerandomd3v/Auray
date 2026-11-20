import { MediaImage as Image } from "../ui/media-image";
import Link from "next/link";
import { useId } from "react";
import type { BagView } from "../../lib/cart/refresh";
import { Price } from "../ui/price";
import { Skeleton } from "../ui/skeleton";

/** Compact, server-priced summary beside the checkout steps. Shows only lines that can be ordered. */
export function OrderSummary({ bag, pending }: { bag: BagView | null; pending: boolean }) {
  // Rendered twice on checkout (phone fold-out and desktop sidebar), so the heading id must be unique.
  const titleId = useId();
  if (!bag) {
    return (
      <div aria-busy="true" className="flex flex-col gap-4 bg-surface-sunken/70 p-6 sm:p-8">
        <span className="sr-only">Loading your order summary</span>
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
    );
  }
  const items = bag.items.filter((i) => i.status === "available");
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-6 bg-surface-sunken/70 p-6 sm:p-8">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id={titleId} className="font-display text-title text-text">
          Your order
        </h2>
        <Link href="/cart" className="link-static inline-flex min-h-6 items-center text-caption text-text">
          Edit bag
        </Link>
      </div>
      <ul aria-busy={pending || undefined} className="flex flex-col gap-4">
        {items.map((item) => (
          <li key={item.variantId} className="grid grid-cols-[3.5rem_1fr_auto] items-start gap-4">
            <div className="relative aspect-[3/4] overflow-hidden bg-surface-sunken">
              {item.image ? <Image src={item.image.url} alt="" fill sizes="56px" className="object-cover" /> : null}
            </div>
            <div className="flex flex-col gap-0.5">
              <p className="text-small text-text">{item.name}</p>
              <p className="text-caption text-text-muted">
                {[item.colour, item.size ? `Size ${item.size}` : null, `Qty ${item.quantity}`].filter(Boolean).join(" · ")}
              </p>
            </div>
            <p className="text-small text-text">{item.lineTotalKobo !== null ? <Price amountKobo={item.lineTotalKobo} /> : null}</p>
          </li>
        ))}
      </ul>
      <dl className="flex flex-col gap-3 border-t border-border pt-4 text-small">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-text-muted">Delivery</dt>
          <dd className="text-text-muted">Quoted after you order</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-text">Total to pay now</dt>
          <dd className="text-body-lg text-text">{bag.productTotalKobo !== null ? <Price amountKobo={bag.productTotalKobo} /> : "Not available"}</dd>
        </div>
      </dl>
      <p className="text-caption text-text-muted">{bag.deliveryDisclosure ?? "Delivery is quoted and paid separately outside this website."}</p>
    </section>
  );
}
