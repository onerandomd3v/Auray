import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ProductGrid } from "../../../../components/catalogue/product-grid";
import { ProductGallery } from "../../../../components/product/product-gallery";
import { VariantPicker } from "../../../../components/product/variant-picker";
import { Accordion, Reveal } from "../../../../components/ui";
import { api } from "../../../../lib/api";
import { productJsonLd, serializeJsonLd } from "../../../../lib/catalogue/structured-data";
import { siteUrl } from "../../../../lib/site-url";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const product = await api().getProduct((await params).slug);
  if (!product) return { title: "Not found" };
  return {
    title: product.name,
    description: product.description ?? undefined,
    alternates: { canonical: `/products/${product.slug}` },
    openGraph: product.images[0] ? { images: [{ url: product.images[0].url, alt: product.images[0].altText }] } : undefined,
  };
}

/** Product page: gallery beside a narrow sticky column with variant selection and details. */
export default async function ProductPage({ params }: Params) {
  const product = await api().getProduct((await params).slug);
  if (!product) notFound();
  const related = await api()
    .listProducts({ category: product.category.slug, limit: 5 })
    .then((page) => page.data.filter((p) => p.slug !== product.slug).slice(0, 4))
    .catch(() => []);
  const url = new URL(`/products/${product.slug}`, siteUrl()).toString();

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(productJsonLd(product, url)) }} />
      <div className="mx-auto grid max-w-page lg:grid-cols-12 lg:gap-12 lg:px-12">
        <div className="lg:col-span-7">
          <ProductGallery images={product.images} name={product.name} />
        </div>

        <div className="px-5 pb-24 pt-10 sm:px-8 lg:col-span-5 lg:px-0 lg:pt-16">
          <div className="mx-auto flex max-w-narrow flex-col gap-8 lg:sticky lg:top-28">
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
              <h1 className="font-display text-display-sm text-text md:text-display-md">{product.name}</h1>
            </div>

            <VariantPicker product={product} />

            <Accordion
              items={[
                { title: "Details", content: product.description ?? "Details coming soon.", defaultOpen: true },
                {
                  title: "Delivery",
                  content:
                    "Your order total covers the products only. After you order, we arrange delivery and contact you with a quote, paid separately outside this website.",
                },
                {
                  title: "Returns and exchanges",
                  content: (
                    <>
                      Contact us with your order reference and we&apos;ll guide you through our{" "}
                      <Link href="/policies/returns-and-refund" className="link-static text-text">
                        Returns and Refund Policy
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

      {related.length ? (
        <section aria-labelledby="related" className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
          <Reveal className="mb-12 flex items-end justify-between gap-6">
            <h2 id="related" className="font-display text-display-sm text-text md:text-display-md">
              You may also like
            </h2>
            <Link href={`/shop/${product.category.slug}`} className="eyebrow link-draw inline-flex min-h-6 items-center text-text">
              View all {product.category.name.toLowerCase()}
            </Link>
          </Reveal>
          <ProductGrid products={related} priorityCount={0} headingLevel="h3" />
        </section>
      ) : null}
    </>
  );
}
