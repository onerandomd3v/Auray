import { MediaImage as Image } from "../ui/media-image";
import type { ProductImage } from "../../lib/api/types";

/**
 * Product images, ordered by `position`.
 * Mobile: a horizontal scroll-snap strip (swipe); with several images the next one peeks in from the edge.
 * Desktop: full-width images stacked beside the sticky info column.
 */
export function ProductGallery({ images, name }: { images: ProductImage[]; name: string }) {
  const ordered = [...images].sort((a, b) => a.position - b.position);
  if (ordered.length === 0) {
    return <div aria-hidden="true" className="aspect-[3/4] bg-surface-sunken" />;
  }
  const several = ordered.length > 1;
  return (
    <section aria-label={`${name} images`}>
      <ul className="flex snap-x snap-mandatory gap-2 overflow-x-auto [scrollbar-width:none] lg:flex-col lg:gap-3 lg:overflow-visible [&::-webkit-scrollbar]:hidden">
        {ordered.map((image, i) => (
          <li
            key={`${image.url}-${i}`}
            className={`relative h-[58svh] shrink-0 snap-start bg-surface-sunken sm:h-auto sm:aspect-[3/4] lg:w-full ${several ? "w-[88%]" : "w-full"}`}
          >
            <Image src={image.url} alt={image.altText} fill priority={i === 0} sizes="(min-width: 1024px) 58vw, 100vw" className="object-cover" />
          </li>
        ))}
      </ul>
    </section>
  );
}
