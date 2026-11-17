import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { cx } from "./cx";
import { Price } from "./price";

type CardImage = { src: string | StaticImageData; alt: string };

type ProductCardProps = {
  href: string;
  name: string;
  /** Lowest active-variant price, from the API. */
  fromPriceKobo: number;
  image: CardImage;
  /** Optional second view, revealed on hover (desktop). */
  hoverImage?: CardImage;
  soldOut?: boolean;
  priority?: boolean;
  sizes?: string;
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
  soldOut,
  priority,
  sizes = "(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw",
  className,
}: ProductCardProps) {
  return (
    <Link href={href} className={cx("group flex flex-col gap-4", className)}>
      <div className="relative aspect-[3/4] overflow-hidden bg-surface-sunken">
        <Image
          src={image.src}
          alt={image.alt}
          fill
          priority={priority}
          sizes={sizes}
          className={cx(
            "object-cover transition-[transform,opacity] duration-[1600ms] ease-soft group-hover:scale-[1.03]",
            hoverImage && "group-hover:opacity-0",
            soldOut && "opacity-80",
          )}
        />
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
      <div className="flex flex-col gap-0.5 px-0.5">
        <h3 className="text-small text-text">{name}</h3>
        <p className="text-small text-text-muted">
          <Price amountKobo={fromPriceKobo} />
          {soldOut ? <span className="ml-2 text-text-subtle">· Sold out</span> : null}
        </p>
      </div>
    </Link>
  );
}
