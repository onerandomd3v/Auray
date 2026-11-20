import type { StaticImageData } from "next/image";
import { MediaImage as Image } from "./media-image";
import Link from "next/link";
import { cx } from "./cx";
import { Price } from "./price";

type CardImage = { src: string | StaticImageData; alt: string };

type ProductCardProps = {
  href: string;
  name: string;
  /** Lowest active-variant price, from the API. */
  fromPriceKobo: number;
  /** Null when the product has no images yet: the card keeps its shape with an empty image well. */
  image: CardImage | null;
  /** Optional second view, revealed on hover (desktop). */
  hoverImage?: CardImage;
  /** Prefix the price with "From" when variants are priced differently. */
  priceFrom?: boolean;
  soldOut?: boolean;
  priority?: boolean;
  sizes?: string;
  /** Keep the page outline unbroken: h2 directly under a page h1, h3 inside a titled section. */
  headingLevel?: "h2" | "h3";
  className?: string;
};

/**
 * Catalogue tile: a tall 3:4 image well, then the name and price in small type.
 * Sold-out products stay visible and are labelled in text, never hidden.
 */
export function ProductCard({
  href,
  name,
  fromPriceKobo,
  image,
  hoverImage,
  priceFrom,
  soldOut,
  priority,
  sizes = "(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw",
  headingLevel: Heading = "h3",
  className,
}: ProductCardProps) {
  return (
    <Link href={href} className={cx("group flex flex-col gap-4", className)}>
      <div className="sheen relative aspect-[3/4] overflow-hidden bg-surface-sunken">
        {image ? (
        <Image
          src={image.src}
          alt={image.alt}
          fill
          priority={priority}
          sizes={sizes}
          className={cx(
            "object-cover transition-[transform,opacity] duration-[1800ms] ease-soft group-hover:scale-[1.045]",
            hoverImage && "group-hover:opacity-0",
            soldOut && "opacity-75 grayscale-[35%]",
          )}
        />
        ) : null}
        {soldOut ? (
          <span aria-hidden="true" className="glass-dark absolute left-3 top-3 z-[2] rounded-pill px-3 py-1 text-caption">
            Sold out
          </span>
        ) : null}
        {hoverImage ? (
          <Image
            src={hoverImage.src}
            alt=""
            fill
            sizes={sizes}
            className="object-cover opacity-0 transition-opacity duration-700 ease-soft group-hover:opacity-100"
          />
        ) : null}
      </div>
      <div className="flex items-baseline justify-between gap-3 px-0.5 max-sm:flex-col max-sm:gap-0.5">
        <Heading className="text-small text-text">{name}</Heading>
        <p className="shrink-0 text-small tabular-nums text-text-muted">
          <Price amountKobo={fromPriceKobo} prefix={priceFrom ? "From" : undefined} />
          {soldOut ? <span className="ml-2">· Sold out</span> : null}
        </p>
      </div>
    </Link>
  );
}
