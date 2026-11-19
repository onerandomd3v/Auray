"use client";

import { MediaImage as Image } from "../ui/media-image";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { loadBag, type BagResult } from "../../app/(site)/cart/actions";
import { bagCount, MAX_LINE_QUANTITY, removeLines, setLineQuantity, type BagLine } from "../../lib/cart/bag";
import type { BagItemView } from "../../lib/cart/refresh";
import { updateBag, useBag, useHydrated } from "../../lib/cart/store";
// Direct imports keep logo SVGs out of this client bundle.
import { Alert } from "../ui/alert";
import { ArrowDisc, Button, ButtonLink } from "../ui/button";
import { cx } from "../ui/cx";
import { EmptyState } from "../ui/empty-state";
import { Price } from "../ui/price";
import { QuantityStepper } from "../ui/quantity-stepper";
import { Skeleton } from "../ui/skeleton";

/**
 * The bag. Quantities change instantly in the browser; names, images, stock and every price come back
 * from the server (`loadBag`) after each change. Checkout stays blocked while any line is unavailable,
 * while prices are being refreshed, or when the bag could not be checked.
 */
export function BagView() {
  const hydrated = useHydrated();
  const lines = useBag();
  const [result, setResult] = useState<BagResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);
  // Phones: a sticky checkout bar shows only while the summary (with its own button) is still below the screen.
  const summaryRef = useRef<HTMLDivElement>(null);
  const [summaryInView, setSummaryInView] = useState(false);
  useEffect(() => {
    const el = summaryRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setSummaryInView(entry.intersectionRatio >= 0.2 || entry.boundingClientRect.top < 0),
      { threshold: [0, 0.2, 1] },
    );
    observer.observe(el);
    return () => observer.disconnect();
  });

  useEffect(() => {
    if (!hydrated || lines.length === 0) return;
    const id = ++latest.current;
    startTransition(async () => {
      const next = await loadBag(lines);
      // Ignore answers to older versions of the bag.
      if (id === latest.current) setResult(next);
    });
  }, [hydrated, lines, attempt]);

  if (!hydrated || (lines.length > 0 && result === null)) return <BagSkeleton />;

  if (lines.length === 0) {
    return (
      <EmptyState
        title="Your bag is empty"
        description="Pieces you add will appear here."
        action={
          <ButtonLink href="/shop" variant="secondary">
            Shop the collection
            <ArrowDisc />
          </ButtonLink>
        }
      />
    );
  }

  if (result && !result.ok) {
    return (
      <Alert
        tone="danger"
        title="Your bag couldn't be checked"
        action={
          <Button size="sm" variant="secondary" loading={pending} onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        }
      >
        {result.message}
      </Alert>
    );
  }

  const bag = result!.ok ? result!.bag : null;
  if (!bag) return null;
  const quantities = new Map(lines.map((l) => [l.variantId, l.quantity]));
  // Show the browser's lines (instant) with the server's description of each.
  const items = bag.items.filter((i) => quantities.has(i.variantId));
  const unavailable = items.filter((i) => i.status !== "available");
  const availableCount = bagCount(lines.filter((l) => items.some((i) => i.variantId === l.variantId && i.status === "available")));
  const blocked = pending || unavailable.length > 0 || bag.productTotalKobo === null;

  return (
    <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
      <section aria-labelledby="bag-items" className="flex flex-col gap-6 lg:col-span-8">
        <h2 id="bag-items" className="sr-only">
          Pieces in your bag
        </h2>
        {unavailable.length ? (
          <Alert
            tone="warning"
            title={unavailable.length === 1 ? "One piece is no longer available" : `${unavailable.length} pieces are no longer available`}
            action={
              <Button size="sm" variant="secondary" onClick={() => updateBag((l) => removeLines(l, unavailable.map((i) => i.variantId)))}>
                Remove {unavailable.length === 1 ? "it" : "them"}
              </Button>
            }
          >
            Remove {unavailable.length === 1 ? "it" : "them"} to continue to checkout.
          </Alert>
        ) : null}
        <ul aria-busy={pending || undefined} className="border-t border-border">
          {items.map((item) => (
            <BagLineItem key={item.variantId} item={item} quantity={quantities.get(item.variantId) ?? item.quantity} />
          ))}
        </ul>
      </section>

      <aside aria-labelledby="summary-title" className="lg:col-span-4">
        <div ref={summaryRef} className="flex flex-col gap-6 bg-surface-sunken/70 p-6 sm:p-8 lg:sticky lg:top-28">
          <h2 id="summary-title" className="font-display text-title text-text">
            Summary
          </h2>
          <dl className={cx("flex flex-col gap-3 text-small transition-opacity duration-300", pending && "opacity-50")}>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-text-muted">
                Products ({availableCount} {availableCount === 1 ? "piece" : "pieces"})
              </dt>
              <dd className="text-text">{bag.productTotalKobo !== null ? <Price amountKobo={bag.productTotalKobo} /> : "Not available"}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-text-muted">Delivery</dt>
              <dd className="text-text-muted">Quoted after you order</dd>
            </div>
            <div aria-live="polite" className="mt-2 flex items-baseline justify-between gap-4 border-t border-border pt-4">
              <dt className="text-text">Total to pay now</dt>
              <dd className="text-body-lg text-text">{bag.productTotalKobo !== null ? <Price amountKobo={bag.productTotalKobo} /> : "Not available"}</dd>
            </div>
          </dl>
          <p className="text-caption text-text-muted">{bag.deliveryDisclosure ?? "Delivery is quoted and paid separately outside this website."}</p>
          {blocked ? (
            <Button size="lg" fullWidth disabled loading={pending}>
              Continue to checkout
            </Button>
          ) : (
            <ButtonLink href="/checkout" size="lg" fullWidth>
              Continue to checkout
              <ArrowDisc />
            </ButtonLink>
          )}
          <p className="text-caption text-text-muted">Prices and stock are confirmed again when you place your order.</p>
        </div>
      </aside>

      {/* Phones only: total and checkout always within reach while scrolling the bag. */}
      <div
        aria-hidden={summaryInView || undefined}
        className={cx(
          "fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-4 border-t border-border bg-surface px-5 pt-3 shadow-[0_-12px_32px_-24px_rgb(102_0_51/0.45)] transition-transform duration-500 ease-soft [padding-bottom:max(0.75rem,env(safe-area-inset-bottom))] lg:hidden",
          summaryInView && "pointer-events-none translate-y-full",
        )}
      >
        <div className="flex flex-col">
          <span className="text-caption text-text-muted">Total to pay now</span>
          <span className="text-body-lg text-text">{bag.productTotalKobo !== null ? <Price amountKobo={bag.productTotalKobo} /> : "Not available"}</span>
        </div>
        {blocked ? (
          <Button disabled tabIndex={summaryInView ? -1 : undefined}>
            Checkout
          </Button>
        ) : (
          <ButtonLink href="/checkout" tabIndex={summaryInView ? -1 : undefined}>
            Checkout
          </ButtonLink>
        )}
      </div>
      <div aria-hidden="true" className="h-16 lg:hidden" />
    </div>
  );
}

function BagLineItem({ item, quantity }: { item: BagItemView; quantity: number }) {
  const href = `/products/${item.productSlug}`;
  const name = item.name ?? "A piece that is no longer available";
  const available = item.status === "available";
  const setQuantity = (n: number) => updateBag((l: BagLine[]) => setLineQuantity(l, item.variantId, n));
  const remove = () => updateBag((l: BagLine[]) => removeLines(l, [item.variantId]));

  return (
    <li className="grid grid-cols-[6rem_1fr] gap-5 border-b border-border py-6 sm:grid-cols-[8rem_1fr] sm:gap-8">
      <Link href={href} tabIndex={-1} aria-hidden="true" className="relative aspect-[3/4] overflow-hidden bg-surface-sunken">
        {item.image ? (
          <Image src={item.image.url} alt="" fill sizes="128px" className={cx("object-cover", !available && "opacity-60 grayscale-[40%]")} />
        ) : null}
      </Link>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h3 className="text-small text-text">
              {item.status === "removed" && !item.name ? (
                name
              ) : (
                <Link href={href} className="link-draw">
                  {name}
                </Link>
              )}
            </h3>
            {item.colour || item.size ? (
              <p className="text-caption text-text-muted">{[item.colour, item.size ? `Size ${item.size}` : null].filter(Boolean).join(" · ")}</p>
            ) : null}
          </div>
          {available && item.lineTotalKobo !== null ? (
            <p className="shrink-0 text-small text-text">
              <Price amountKobo={item.lineTotalKobo} />
            </p>
          ) : null}
        </div>

        {available ? (
          item.unitPriceKobo !== null && quantity > 1 ? (
            <p className="text-caption text-text-muted">
              <Price amountKobo={item.unitPriceKobo} /> each
            </p>
          ) : null
        ) : (
          <p className="text-caption text-danger">{item.status === "sold_out" ? "Sold out in this size. Remove it to continue." : "No longer available. Remove it to continue."}</p>
        )}

        <div className="mt-auto flex items-center justify-between gap-4 pt-2">
          {available ? (
            <QuantityStepper label={`Quantity of ${name}`} value={quantity} max={MAX_LINE_QUANTITY} onChange={setQuantity} />
          ) : (
            <span />
          )}
          <button type="button" onClick={remove} className="link-static inline-flex min-h-6 items-center text-caption text-text">
            Remove<span className="sr-only"> {name}</span>
          </button>
        </div>
      </div>
    </li>
  );
}

function BagSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-12 lg:grid-cols-12 lg:gap-16">
      <span className="sr-only">Loading your bag</span>
      <div className="flex flex-col border-t border-border lg:col-span-8">
        {Array.from({ length: 2 }, (_, i) => (
          <div key={i} className="grid grid-cols-[6rem_1fr] gap-5 border-b border-border py-6 sm:grid-cols-[8rem_1fr] sm:gap-8">
            <Skeleton className="aspect-[3/4]" />
            <div className="flex flex-col gap-3">
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-3 w-1/4" />
              <Skeleton className="mt-auto h-11 w-32 rounded-pill" />
            </div>
          </div>
        ))}
      </div>
      <Skeleton className="h-72 lg:col-span-4" />
    </div>
  );
}
