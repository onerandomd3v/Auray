"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import type { Product } from "../../lib/api/types";
import { addToBag } from "../../lib/cart/bag";
import { updateBag } from "../../lib/cart/store";
import { colourOptions, defaultSelection, isSoldOut, priceRange, resolveVariant, sizeOptions } from "../../lib/catalogue/variants";
// Direct imports (not the ui barrel) keep logo SVGs out of this client bundle and out of tests.
import { Button } from "../ui/button";
import { OptionGroup } from "../ui/option-group";
import { Price } from "../ui/price";

/**
 * Colour and size selection for one product. Sizes are recomputed for the chosen colour, the price
 * follows the selected variant, and availability is announced politely. "Add to bag" stores only the
 * variant id, product slug and quantity; the bag page asks the server for price and stock.
 */
export function VariantPicker({ product }: { product: Product }) {
  const initial = defaultSelection(product);
  const [colour, setColour] = useState(initial.colour);
  const [size, setSize] = useState(initial.size);
  // The variant just added, so the confirmation clears as soon as the selection changes.
  const [added, setAdded] = useState<string | null>(null);

  const colours = colourOptions(product);
  const sizes = sizeOptions(product, colour);
  const variant = resolveVariant(product, colour, size);
  const range = priceRange(product);
  const soldOut = isSoldOut(product);
  const variantAvailable = variant?.availability.status === "in_stock";

  const onChange = (e: FormEvent<HTMLFormElement>) => {
    const target = e.target as HTMLInputElement;
    setAdded(null);
    if (target.name === "color") {
      setColour(target.value);
      // Keep the size only if it exists in the new colour.
      const stillValid = sizeOptions(product, target.value).some((s) => s.value === size && !s.disabled);
      if (!stillValid) setSize(undefined);
    }
    if (target.name === "size") setSize(target.value);
  };

  const justAdded = added !== null && added === variant?.id;
  useEffect(() => {
    if (!added) return;
    const timer = window.setTimeout(() => setAdded(null), 6000);
    return () => window.clearTimeout(timer);
  }, [added]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!variant || !variantAvailable) return;
    updateBag((lines) => addToBag(lines, { variantId: variant.id, productSlug: product.slug }));
    setAdded(variant.id);
  };

  const status = justAdded
    ? "Added to your bag."
    : soldOut
    ? "This piece is sold out."
    : !size
      ? "Select a size."
      : variantAvailable
        ? "In stock."
        : `Sold out in ${size}${colours.length > 1 ? `, ${colour}` : ""}.`;

  const buttonLabel = soldOut ? "Sold out" : !size ? "Select a size" : variantAvailable ? (justAdded ? "Add another" : "Add to bag") : "Sold out in this size";

  return (
    <form className="flex flex-col gap-8" onChange={onChange} onSubmit={onSubmit} aria-describedby="bag-note">
      <p className="text-body-lg tabular-nums text-text">
        {variant ? (
          <Price amountKobo={variant.price.amountKobo} />
        ) : (
          <Price amountKobo={range.min} prefix={range.min !== range.max ? "From" : undefined} />
        )}
      </p>

      {colours.length > 1 ? (
        <OptionGroup name="color" legend={`Colour: ${colour ?? "choose"}`} options={colours} defaultValue={colour} />
      ) : null}

      <OptionGroup
        key={colour}
        name="size"
        legend={colours.length === 1 ? `Size · ${colours[0].label}` : "Size"}
        options={sizes}
        defaultValue={size}
      />
      <p className="-mt-5 text-caption text-text-muted">
        Each garment is made to order. Please check your size before ordering. See the{" "}
        <Link href="/policies/returns-and-refund" className="link-static text-text">Returns and Refund Policy</Link>{" "}
        for size-related terms.
      </p>

      <input type="hidden" name="variantId" value={variant?.id ?? ""} />

      <div className="flex flex-col gap-3">
        <p role="status" className="flex min-h-6 items-center justify-between gap-4 text-caption text-text-muted">
          <span>{status}</span>
          {justAdded ? (
            <Link href="/cart" className="link-static inline-flex min-h-6 items-center text-text">
              View bag
            </Link>
          ) : null}
        </p>
        <Button type="submit" size="lg" fullWidth disabled={!variantAvailable}>
          {buttonLabel}
        </Button>
          <p id="bag-note" className="text-caption text-text-muted">
          Delivery is quoted and paid separately, after you order.
        </p>
      </div>
    </form>
  );
}
