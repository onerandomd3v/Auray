import { MediaImage as Image } from "../../components/ui/media-image";
import Link from "next/link";
import pair from "@auray/brand/images/placeholders/editorial-pair-quilted.webp";
import hero from "@auray/brand/images/placeholders/portrait-fan-mustard.webp";
import story from "@auray/brand/images/placeholders/texture-print-fabric.webp";
import { ProductGrid } from "../../components/catalogue/product-grid";
import { ArrowDisc, ButtonLink, Price, Reveal } from "../../components/ui";
import { loadHomepageData } from "../../lib/homepage-data";
import { priceRange } from "../../lib/catalogue/variants";

const HERO_WORDS = ["Timeless.", "Versatile.", "You"];
export default async function HomePage() {
  const { categories, newIn, all, heroProduct } = await loadHomepageData();
  const primaryCategories = categories.data.filter((category) => category.parentSlug === null);
  const withCover = primaryCategories
    .map((category) => {
      const descendantSlugs = new Set([category.slug]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const child of categories.data) {
          if (child.parentSlug && descendantSlugs.has(child.parentSlug) && !descendantSlugs.has(child.slug)) {
            descendantSlugs.add(child.slug);
            changed = true;
          }
        }
      }
      return { category, cover: all.data.find((product) => descendantSlugs.has(product.category.slug))?.images[0] };
    })
    .filter((c) => c.cover);
  const featured = withCover.slice(0, 2);
  const more = primaryCategories.filter((c) => !featured.some((f) => f.category.slug === c.slug));

  return (
    <>
      {/* Full-bleed hero; the sticky header floats over it (see HeaderFrame). */}
      <section id="hero" aria-labelledby="hero-title" className="relative -mt-16 h-[100svh] min-h-[38rem] overflow-hidden bg-surface-deep lg:-mt-20">
        <Image src={hero} alt="Woman in a mustard balloon-sleeve top holding a painted fan" fill priority sizes="100vw" className="animate-settle object-cover object-[50%_25%]" />
        <div aria-hidden="true" className="absolute inset-x-0 top-0 h-56 bg-linear-to-b from-black/45 via-black/10 to-transparent" />
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-3/4 bg-linear-to-t from-black/65 via-black/20 to-transparent" />

        <div className="absolute inset-x-0 bottom-0 mx-auto grid max-w-page items-end gap-10 px-5 pb-12 sm:px-8 sm:pb-16 lg:grid-cols-[1fr_auto] lg:px-12 lg:pb-20">
          <div className="flex flex-col gap-8">
            <p className="index animate-fade-in text-ivory/80 [animation-delay:200ms]">The new season</p>
            <h1 id="hero-title" className="font-display text-display-2xl text-ivory">
              {HERO_WORDS.map((word, i) => (
                <span key={word} className="inline-block overflow-hidden pb-[0.1em] pr-[0.22em] align-bottom">
                  <span className="inline-block animate-rise" style={{ animationDelay: `${250 + i * 130}ms` }}>
                    {word}
                  </span>
                </span>
              ))}
            </h1>
            <ButtonLink href="/shop" variant="glass" size="lg" className="animate-fade-up self-start [animation-delay:750ms]">
              Shop the new season
              <ArrowDisc />
            </ButtonLink>
          </div>

          {heroProduct ? (
            <Link
              href={`/products/${heroProduct.slug}`}
              className="glass-dark group hidden animate-fade-in items-center gap-4 rounded-pill py-2 pl-2 pr-6 transition-colors duration-500 ease-soft [animation-delay:1100ms] hover:bg-ivory/25 lg:flex"
            >
              <span className="relative size-12 overflow-hidden rounded-pill bg-ivory/20">
                {heroProduct.images[0] ? <Image src={heroProduct.images[0].url} alt="" fill sizes="48px" className="object-cover" /> : null}
              </span>
              <span className="flex flex-col">
                <span className="text-small">{heroProduct.name}</span>
                <span className="text-caption tabular-nums text-ivory/75">
                  <Price amountKobo={priceRange(heroProduct).min} />
                </span>
              </span>
            </Link>
          ) : null}
        </div>
      </section>

      {/* Editorial split: a large statement against one portrait of a man and a woman (Auray is unisex). */}
      <section aria-labelledby="statement" className="mx-auto max-w-page px-5 py-28 sm:px-8 md:py-44 lg:px-12">
        <div className="grid gap-16 lg:grid-cols-12 lg:items-end">
          <Reveal className="flex flex-col gap-10 lg:col-span-7">
            <p className="index flex gap-4 text-text-muted">
              <span>01</span>
              <span>Our view</span>
            </p>
            <h2 id="statement" className="font-display text-display-lg text-text md:text-display-xl">
              Clothes made to be worn for years, not for a season.
            </h2>
            <p className="max-w-md text-body-lg font-light text-text-muted">
              Each piece is cut to be worn often and kept for a long time, so a small wardrobe goes a long way.
            </p>
            <ButtonLink href="/shop" variant="secondary" className="self-start">
              Shop the collection
              <ArrowDisc />
            </ButtonLink>
          </Reveal>
          <Reveal delay={150} className="lg:col-span-4 lg:col-start-9">
            <div className="sheen group relative aspect-[3/4] overflow-hidden bg-surface-sunken">
              <Image
                src={pair}
                alt="A man in a quilted beige jacket and tie beside a woman in a black coat and gele"
                fill
                sizes="(min-width: 1024px) 30vw, 100vw"
                className="object-cover transition-transform duration-[2400ms] ease-soft group-hover:scale-[1.04]"
              />
            </div>
          </Reveal>
        </div>
      </section>

      {/* Full-bleed category tiles: name and a glass button laid over the photograph. */}
      <section aria-labelledby="categories-title">
        <h2 id="categories-title" className="sr-only">
          Shop by category
        </h2>
        <div className="grid md:grid-cols-2">
          {featured.map(({ category, cover }, i) => (
            <div key={category.slug} className="group relative h-[64svh] min-h-[26rem] overflow-hidden bg-surface-deep md:h-[92svh]">
              {/* The image is a mouse/touch shortcut; the button is the accessible link. */}
              <Link href={`/shop/${category.slug}`} tabIndex={-1} aria-hidden="true" className="sheen absolute inset-0">
                <Image
                  src={cover!.url}
                  alt=""
                  fill
                  sizes="(min-width: 768px) 50vw, 100vw"
                  className="object-cover transition-transform duration-[2400ms] ease-soft group-hover:scale-[1.04]"
                />
              </Link>
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-linear-to-t from-black/60 via-black/15 to-transparent" />
              <Reveal delay={i * 120} className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-start gap-6 p-6 sm:p-10 lg:p-12">
                <p className="index text-ivory/75">{String(i + 2).padStart(2, "0")}</p>
                <h3 className="font-display text-display-xl text-ivory">{category.name}</h3>
                <ButtonLink href={`/shop/${category.slug}`} variant="glass" className="pointer-events-auto">
                  Shop now<span className="sr-only">, {category.name}</span>
                  <ArrowDisc />
                </ButtonLink>
              </Reveal>
            </div>
          ))}
        </div>
        {more.length ? (
          <div className="mx-auto max-w-page px-5 sm:px-8 lg:px-12">
            <p className="flex flex-wrap items-baseline gap-x-6 gap-y-2 border-b border-border py-6 text-small text-text-muted">
              <span className="eyebrow">More categories</span>
              {more.map((c) => (
                <Link key={c.slug} href={`/shop/${c.slug}`} className="link-static inline-flex min-h-6 items-center text-text">
                  {c.name}
                </Link>
              ))}
            </p>
          </div>
        ) : null}
      </section>

      {/* The one dark moment: deep wine and ivory type. */}
      <section aria-labelledby="story" className="bg-surface-deep text-ivory">
        <div className="mx-auto grid max-w-page items-center gap-14 px-5 py-24 sm:px-8 lg:grid-cols-12 lg:px-12 lg:py-36">
          <Reveal className="lg:col-span-6">
            <div className="sheen group relative aspect-[4/5] overflow-hidden">
              <Image
                src={story}
                alt="Folds of black and white geometric printed fabric"
                fill
                sizes="(min-width: 1024px) 50vw, 100vw"
                className="object-cover transition-transform duration-[2400ms] ease-soft group-hover:scale-[1.04]"
              />
            </div>
          </Reveal>
          <Reveal delay={120} className="flex flex-col gap-8 lg:col-span-5 lg:col-start-8">
            <p className="index flex gap-4 text-ivory/70">
              <span>{String(featured.length + 2).padStart(2, "0")}</span>
              <span>How we make</span>
            </p>
            <h2 id="story" className="font-display text-display-lg md:text-display-xl">
              Fewer, better pieces.
            </h2>
            <p className="max-w-md text-body-lg font-light text-ivory/80">
              We make a small number of pieces each season, in fabrics that hold their shape. Wear them to work and to dinner, then again
              next year.
            </p>
            <ButtonLink href="/shop" variant="glass" className="self-start">
              Shop all pieces
              <ArrowDisc />
            </ButtonLink>
          </Reveal>
        </div>
      </section>
      <section aria-labelledby="new-in" className="mx-auto max-w-page px-5 py-28 sm:px-8 md:py-40 lg:px-12">
        <Reveal className="mb-12 flex items-end justify-between gap-6">
          <div className="flex flex-col gap-4">
            <p className="index text-text-muted">{String(featured.length + 3).padStart(2, "0")}</p>
            <h2 id="new-in" className="font-display text-display-md text-text md:text-display-lg">
              New in
            </h2>
          </div>
          <Link href="/shop" className="eyebrow link-draw inline-flex min-h-6 items-center text-text">
            View all
          </Link>
        </Reveal>
        <ProductGrid products={newIn.data} priorityCount={0} headingLevel="h3" />
      </section>

    </>
  );
}
