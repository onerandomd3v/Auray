import Image from "next/image";
import Link from "next/link";
import hero from "@auray/brand/images/placeholders/portrait-fan-mustard.webp";
import story from "@auray/brand/images/placeholders/texture-print-fabric.webp";
import { ProductGrid } from "../../components/catalogue/product-grid";
import { ButtonLink, LogoMark, Reveal } from "../../components/ui";
import { api } from "../../lib/api";

export default async function HomePage() {
  const [categories, newIn, all] = await Promise.all([
    api().listCategories(),
    api().listProducts({ sort: "newest", limit: 4 }),
    api().listProducts({ limit: 100 }),
  ]);
  const withCover = categories.data
    .map((category) => ({ category, cover: all.data.find((p) => p.category.slug === category.slug)?.images[0] }))
    .filter((c) => c.cover);
  const featured = withCover.slice(0, 2);
  const more = categories.data.filter((c) => !featured.some((f) => f.category.slug === c.slug));

  return (
    <>
      {/* Full-bleed hero; the sticky header floats over it (see HeaderFrame). */}
      <section id="hero" aria-labelledby="hero-title" className="relative -mt-16 h-[100svh] min-h-[36rem] lg:-mt-20">
        <Image src={hero} alt="Woman in a mustard balloon-sleeve top holding a painted fan" fill priority sizes="100vw" className="animate-fade-in object-cover object-[50%_25%]" />
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-56 bg-linear-to-b from-black/50 via-black/15 to-transparent" />
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-2/3 bg-linear-to-t from-black/55 via-black/15 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 mx-auto flex max-w-page flex-col gap-6 px-5 pb-14 sm:px-8 sm:pb-20 lg:flex-row lg:items-end lg:justify-between lg:px-12">
          <div className="flex max-w-2xl animate-fade-up flex-col gap-5 [animation-delay:300ms]">
            <p className="eyebrow text-ivory/85">The new season</p>
            <h1 id="hero-title" className="font-display text-display-md text-ivory sm:text-display-lg xl:text-display-xl">
              Timeless. Versatile. You
            </h1>
            <Link href="/shop" className="eyebrow link-static mt-2 self-start text-ivory focus-visible:outline-ivory inline-flex min-h-6 items-center">
              Shop the new season
            </Link>
          </div>
          <Link href="/products/mustard-statement-top" className="hidden animate-fade-in text-small text-ivory/85 [animation-delay:700ms] hover:text-ivory lg:block">
            Mustard Statement Top
          </Link>
        </div>
      </section>

      <section aria-labelledby="statement" className="mx-auto max-w-page px-5 py-28 sm:px-8 md:py-40 lg:px-12">
        <Reveal className="mx-auto flex max-w-3xl flex-col items-center gap-8 text-center">
          <LogoMark className="h-5 w-6 text-olive" />
          <h2 id="statement" className="font-display text-display-sm text-text md:text-display-md">
            Clothes made to be worn for years, not for a season.
          </h2>
          <Link href="/shop" className="eyebrow link-static text-text inline-flex min-h-6 items-center">
            Shop the collection
          </Link>
        </Reveal>
      </section>

      <section aria-label="Shop by category" className="mx-auto max-w-page px-5 sm:px-8 lg:px-12">
        <div className="grid gap-x-3 gap-y-12 md:grid-cols-2">
          {featured.map(({ category, cover }, i) => (
            <Reveal key={category.slug} delay={i * 120} className="group flex flex-col">
              {/* The image is a mouse/touch shortcut; the button below is the accessible link. */}
              <Link href={`/shop/${category.slug}`} tabIndex={-1} aria-hidden="true" className="relative block aspect-[4/5] overflow-hidden bg-surface-sunken">
                <Image
                  src={cover!.url}
                  alt=""
                  fill
                  sizes="(min-width: 768px) 50vw, 100vw"
                  className="object-cover transition-transform duration-[1600ms] ease-soft group-hover:scale-[1.03]"
                />
              </Link>
              <h3 className="mt-6 font-display text-title text-text">{category.name}</h3>
              <ButtonLink href={`/shop/${category.slug}`} variant="secondary" size="sm" className="mt-4 self-start">
                Shop {category.name.toLowerCase()}
              </ButtonLink>
            </Reveal>
          ))}
        </div>
        {more.length ? (
          <p className="mt-12 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-small text-text-muted">
            <span className="eyebrow">More categories</span>
            {more.map((c) => (
              <Link key={c.slug} href={`/shop/${c.slug}`} className="link-static text-text inline-flex min-h-6 items-center">
                {c.name}
              </Link>
            ))}
          </p>
        ) : null}
      </section>

      <section aria-labelledby="new-in" className="mx-auto max-w-page px-5 py-28 sm:px-8 md:py-40 lg:px-12">
        <div className="mb-10 flex items-baseline justify-between gap-6 border-b border-border pb-5">
          <h2 id="new-in" className="eyebrow text-text">
            New in
          </h2>
          <Link href="/shop" className="eyebrow link-draw text-text inline-flex min-h-6 items-center">
            View all
          </Link>
        </div>
        <ProductGrid products={newIn.data} priorityCount={0} headingLevel="h3" />
      </section>

      <section aria-labelledby="story" className="grid bg-surface-sunken lg:grid-cols-2">
        <div className="relative aspect-[4/5] lg:aspect-auto lg:min-h-[44rem]">
          <Image src={story} alt="Folds of black and white geometric printed fabric" fill sizes="(min-width: 1024px) 50vw, 100vw" className="object-cover" />
        </div>
        <Reveal className="flex flex-col justify-center gap-6 px-5 py-20 sm:px-12 lg:px-20 xl:px-28">
          <h2 id="story" className="font-display text-display-sm text-text md:text-display-md">
            Fewer, better pieces.
          </h2>
          <p className="max-w-md text-body-lg font-light text-text-muted">
            We make a small number of pieces each season, in fabrics that hold their shape. Wear them to work and to dinner, then again
            next year.
          </p>
          <Link href="/shop" className="eyebrow link-static mt-2 self-start text-text inline-flex min-h-6 items-center">
            Shop all pieces
          </Link>
        </Reveal>
      </section>
    </>
  );
}
