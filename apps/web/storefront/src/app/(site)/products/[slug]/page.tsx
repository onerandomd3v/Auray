import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isSoldOut, lowestPriceKobo } from "../../../../components/catalogue/product-grid";
import { Accordion, Button, OptionGroup, Price } from "../../../../components/ui";
import { api } from "../../../../lib/api";
import type { Product } from "../../../../lib/api/types";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const product = await api().getProduct((await params).slug);
  if (!product) return { title: "Not found" };
  return {
    title: product.name,
    description: product.description ?? undefined,
    openGraph: product.images[0] ? { images: [{ url: product.images[0].url, alt: product.images[0].altText }] } : undefined,
  };
}

function options(product: Product) {
  const colours = [...new Map(product.variants.map((v) => [v.color, v])).values()];
  const sizes = [...new Set(product.variants.map((v) => v.size))];
  const firstAvailable = product.variants.find((v) => v.availability.status === "in_stock");
  return {
    colours: colours.map((v) => ({
      value: v.color,
      label: v.color,
      swatch: v.colorCode ?? undefined,
      disabled: product.variants.filter((x) => x.color === v.color).every((x) => x.availability.status === "out_of_stock"),
    })),
    sizes: sizes.map((size) => ({
      value: size,
      label: size,
      disabled: product.variants.filter((x) => x.size === size).every((x) => x.availability.status === "out_of_stock"),
    })),
    defaults: { color: firstAvailable?.color, size: firstAvailable?.size },
  };
}

/** Product page: stacked images beside a narrow sticky info column. Add to bag arrives in COD-392/COD-398. */
export default async function ProductPage({ params }: Params) {
  const product = await api().getProduct((await params).slug);
  if (!product) notFound();
  const soldOut = isSoldOut(product);
  const { colours, sizes, defaults } = options(product);

  return (
    <div className="mx-auto grid max-w-page lg:grid-cols-12 lg:gap-12 lg:px-12">
      <div className="flex flex-col gap-3 lg:col-span-7">
        {product.images.map((image, i) => (
          <div key={image.url} className="relative aspect-[3/4] bg-surface-sunken">
            <Image src={image.url} alt={image.altText} fill priority={i === 0} sizes="(min-width: 1024px) 58vw, 100vw" className="object-cover" />
          </div>
        ))}
      </div>

      <div className="px-5 pb-24 pt-10 sm:px-8 lg:col-span-5 lg:px-0 lg:pt-16">
        <div className="mx-auto flex max-w-narrow flex-col gap-10 lg:sticky lg:top-28">
          <div className="flex flex-col gap-3">
            <nav aria-label="Breadcrumb">
              <ol className="flex gap-2 text-caption text-text-muted">
                <li>
                  <Link href="/shop" className="link-draw inline-flex min-h-6 items-center">
                    Shop
                  </Link>
                  <span aria-hidden="true"> / </span>
                </li>
                <li>
                  <Link href={`/shop/${product.category.slug}`} className="link-draw inline-flex min-h-6 items-center">
                    {product.category.name}
                  </Link>
                </li>
              </ol>
            </nav>
            <h1 className="font-display text-title text-text md:text-display-sm">{product.name}</h1>
            <p className="text-small text-text-muted">
              <Price amountKobo={lowestPriceKobo(product)} />
              {soldOut ? <span className="ml-2">· Sold out</span> : null}
            </p>
          </div>

          <form className="flex flex-col gap-8" aria-describedby="bag-note">
            {colours.length > 1 ? <OptionGroup name="color" legend="Colour" options={colours} defaultValue={defaults.color} /> : null}
            <OptionGroup name="size" legend={colours.length === 1 ? `Size · ${colours[0].label}` : "Size"} options={sizes} defaultValue={defaults.size} />
            <div className="flex flex-col gap-3">
              <Button type="button" fullWidth disabled>
                {soldOut ? "Sold out" : "Add to bag"}
              </Button>
              <p id="bag-note" className="text-caption text-text-muted">
                {soldOut ? "This piece is currently sold out." : "Online ordering opens soon."} Delivery is quoted and paid separately.
              </p>
            </div>
          </form>

          <Accordion
            items={[
              { title: "Details", content: product.description ?? "Details coming soon.", defaultOpen: true },
              {
                title: "Delivery",
                content: "Your order total covers the products only. After you order, we arrange delivery and contact you with a quote, paid separately outside this website.",
              },
              {
                title: "Returns and exchanges",
                content: (
                  <>
                    Contact us with your order reference and we&apos;ll guide you through our{" "}
                    <Link href="/policies" className="link-static text-text">
                      Business Policies
                    </Link>
                    .
                  </>
                ),
              },
            ]}
          />
        </div>
      </div>
    </div>
  );
}
