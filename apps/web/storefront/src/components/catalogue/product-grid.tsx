import type { Product } from "../../lib/api/types";
import { ButtonLink, EmptyState, ProductCard, Reveal } from "../ui";

export const lowestPriceKobo = (p: Product) => Math.min(...p.variants.map((v) => v.price.amountKobo));
export const isSoldOut = (p: Product) => p.variants.every((v) => v.availability.status === "out_of_stock");

/** Product grid: 2 → 3 → 4 columns with tight gutters so images read as one surface. */
export function ProductGrid({
  products,
  priorityCount = 4,
  headingLevel = "h2",
}: {
  products: Product[];
  priorityCount?: number;
  /** "h2" when the grid sits directly under the page h1; "h3" inside a titled section. */
  headingLevel?: "h2" | "h3";
}) {
  if (products.length === 0) {
    return (
      <EmptyState
        title="Nothing here yet"
        description="New pieces are on their way. You can still browse the rest of the collection."
        action={
          <ButtonLink href="/shop" variant="secondary">
            Shop all
          </ButtonLink>
        }
      />
    );
  }
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-12 md:grid-cols-3 xl:grid-cols-4">
      {products.map((product, i) => (
        <Reveal key={product.slug} delay={(i % 4) * 90}>
          <ProductCard
            href={`/products/${product.slug}`}
            name={product.name}
            fromPriceKobo={lowestPriceKobo(product)}
            image={{ src: product.images[0]?.url ?? "", alt: product.images[0]?.altText ?? product.name }}
            hoverImage={product.images[1] ? { src: product.images[1].url, alt: "" } : undefined}
            soldOut={isSoldOut(product)}
            priority={i < priorityCount}
            headingLevel={headingLevel}
          />
        </Reveal>
      ))}
    </div>
  );
}
