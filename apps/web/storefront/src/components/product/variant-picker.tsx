"use client";

import { useState, type FormEvent } from "react";
import type { Product } from "../../lib/api/types";
import { colourOptions, defaultSelection, isSoldOut, priceRange, resolveVariant, sizeOptions } from "../../lib/catalogue/variants";
// Direct imports (not the ui barrel) keep logo SVGs out of this client bundle and out of tests.
import { Button } from "../ui/button";
import { OptionGroup } from "../ui/option-group";
import { Price } from "../ui/price";

/**
 * Colour and size selection for one product. Sizes are recomputed for the chosen colour, the price
 * follows the selected variant, and availability is announced politely. The selected variant id is
 * the only thing the cart will send; the server re-checks price and stock.
 */
export function VariantPicker({ product }: { product: Product }) {
  const initial = defaultSelection(product);
  const [colour, setColour] = useState(initial.colour);
  const [size, setSize] = useState(initial.size);

  const colours = colourOptions(product);
  const sizes = sizeOptions(product, colour);
  const variant = resolveVariant(product, colour, size);
  const range = priceRange(product);
  const soldOut = isSoldOut(product);
  const variantAvailable = variant?.availability.status === "in_stock";

  const onChange = (e: FormEvent<HTMLFormElement>) => {
    const target = e.target as HTMLInputElement;
    if (target.name === "color") {
      setColour(target.value);
      // Keep the size only if it exists in the new colour.
      const stillValid = sizeOptions(product, target.value).some((s) => s.value === size && !s.disabled);
      if (!stillValid) setSize(undefined);
    }
    if (target.name === "size") setSize(target.value);
  };

  const status = soldOut
    ? "This piece is sold out."
    : !size
      ? "Select a size."
      : variantAvailable
        ? "In stock."
        : `Sold out in ${size}${colours.length > 1 ? `, ${colour}` : ""}.`;

  const buttonLabel = soldOut ? "Sold out" : !size ? "Select a size" : variantAvailable ? "Add to bag" : "Sold out in this size";

  return (
    <form className="flex flex-col gap-8" onChange={onChange} onSubmit={(e) => e.preventDefault()} aria-describedby="bag-note">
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

      <input type="hidden" name="variantId" value={variant?.id ?? ""} />

      <div className="flex flex-col gap-3">
        <p role="status" className="text-caption text-text-muted">
          {status}
        </p>
        <Button type="submit" size="lg" fullWidth disabled>
          {buttonLabel}
        </Button>
        <p id="bag-note" className="text-caption text-text-muted">
          Online ordering opens soon. Delivery is quoted and paid separately.
        </p>
      </div>
    </form>
  );
}
