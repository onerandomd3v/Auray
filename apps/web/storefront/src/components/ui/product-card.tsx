import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { cx } from "./cx";
import { Badge } from "./badge";
import { Price } from "./price";

type ProductCardProps = {
  href: string;
  name: string;
  /** Lowest active-variant price, from the API. */
  fromPriceKobo: number;
  image: { src: string | StaticImageData; alt: string };
  soldOut?: boolean;
  priority?: boolean;
  className?: string;
};

/** Catalogue tile: 4:5 image, name and price. Sold-out products stay visible and are labelled. */
export function ProductCard({ href, name, fromPriceKobo, image, soldOut, priority, className }: ProductCardProps) {
  return (
    <Link href={href} className={cx("group flex flex-col gap-3", className)}>
      <div className="relative aspect-[4/5] overflow-hidden rounded-card bg-surface-sunken">
        <Image
          src={image.src}
          alt={image.alt}
          fill
          priority={priority}
          sizes="(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw"
          className={cx("object-cover transition-transform duration-700 ease-soft group-hover:scale-[1.03]", soldOut && "opacity-70")}
        />
        {soldOut ? (
          <Badge tone="neutral" className="absolute left-3 top-3">
            Sold out
          </Badge>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="text-body text-text group-hover:underline group-hover:underline-offset-4">{name}</h3>
        <Price amountKobo={fromPriceKobo} className="text-small text-text-muted" />
      </div>
    </Link>
  );
}
