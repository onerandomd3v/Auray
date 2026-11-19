"use client";

import { useState, useTransition } from "react";
import { loadMoreProducts } from "../../app/(site)/shop/actions";
import type { Product } from "../../lib/api/types";
import type { CatalogueQuery } from "../../lib/catalogue/query";
import { isSoldOut, priceRange } from "../../lib/catalogue/variants";
import { Alert, Button, ProductCard } from "../ui";

type LoadMoreProps = { query: CatalogueQuery; category?: string; initialCursor: string; headingLevel?: "h2" | "h3" };

/** Appends further pages using the API's opaque cursor. Announces each batch to screen readers. */
export function LoadMore({ query, category, initialCursor, headingLevel = "h2" }: LoadMoreProps) {
  const [products, setProducts] = useState<Product[]>([]);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [failed, setFailed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [pending, startTransition] = useTransition();

  const load = () => {
    if (!cursor) return;
    setFailed(false);
    startTransition(async () => {
      try {
        const page = await loadMoreProducts(query, category, cursor);
        setProducts((prev) => [...prev, ...page.data]);
        setCursor(page.meta.nextCursor);
        setAnnouncement(`${page.data.length} more ${page.data.length === 1 ? "piece" : "pieces"} loaded.`);
      } catch {
        setFailed(true);
      }
    });
  };

  return (
    <>
      {products.length ? (
        <div className="mt-12 grid grid-cols-2 gap-x-3 gap-y-12 md:grid-cols-3 xl:grid-cols-4">
          {products.map((product) => {
            const { min, max } = priceRange(product);
            return (
              <ProductCard
                key={product.slug}
                href={`/products/${product.slug}`}
                name={product.name}
                fromPriceKobo={min}
                priceFrom={min !== max}
                image={product.images[0] ? { src: product.images[0].url, alt: product.images[0].altText || product.name } : null}
                soldOut={isSoldOut(product)}
                headingLevel={headingLevel}
              />
            );
          })}
        </div>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {failed ? (
        <Alert tone="danger" title="We couldn't load more pieces" className="mx-auto mt-12 max-w-xl" action={<Button size="sm" variant="secondary" onClick={load}>Try again</Button>}>
          Please check your connection and try again.
        </Alert>
      ) : null}
      {cursor && !failed ? (
        <div className="mt-16 flex justify-center">
          <Button variant="secondary" onClick={load} loading={pending}>
            Load more
          </Button>
        </div>
      ) : null}
    </>
  );
}
