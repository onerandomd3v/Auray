import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VariantPicker } from "../../src/components/product/variant-picker";
import type { Product, Variant } from "../../src/lib/api/types";
import { activeFilters, catalogueHref, hasRefinements, PAGE_SIZE, parseCatalogueQuery, toProductQuery } from "../../src/lib/catalogue/query";
import { productJsonLd, serializeJsonLd } from "../../src/lib/catalogue/structured-data";
import { featuredProduct } from "../../src/lib/catalogue/featured-product";
import { loadHomepageData } from "../../src/lib/homepage-data";
import { colourOptions, defaultSelection, facetsFrom, isSoldOut, priceRange, resolveVariant, sizeOptions, sortSizes } from "../../src/lib/catalogue/variants";

let n = 0;
const emptyProductPage: Product[] = [];
const variant = (color: string, size: string, inStock = true, kobo = 1000000): Variant => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  color,
  colorCode: color === "Olive" ? "#636B2F" : "#1A1A1A",
  size,
  price: { amountKobo: kobo, currency: "NGN" },
  availability: { status: inStock ? "in_stock" : "out_of_stock" },
});

const product = (variants: Variant[], name = "Test Shirt"): Product => ({
  slug: "test-shirt",
  name,
  description: "A shirt.",
  category: { slug: "men", name: "Men", description: null, parentSlug: null },
  images: [{ url: "/a.webp", altText: "Shirt", position: 0 }],
  variants,
});

test("homepage promotion selects only a product already returned by the published products response", () => {
  assert.equal(featuredProduct(emptyProductPage), null);
  const first = product([variant("Olive", "S")], "First published product");
  const second = product([variant("Black", "M")], "Second published product");
  assert.equal(featuredProduct([first])?.slug, first.slug);
  assert.equal(featuredProduct([first, second])?.slug, first.slug);
  assert.notEqual(featuredProduct([first, second])?.name, "mustard-statement-top");
});

test("homepage data supports an empty published catalogue without a product lookup", async () => {
  const productRequests: unknown[] = [];
  const emptyPage = { data: [], meta: { nextCursor: null } };
  const client = {
    async listCategories() { return emptyPage; },
    async listProducts(query?: unknown) { productRequests.push(query); return emptyPage; },
    async getProduct() { assert.fail("homepage must not fetch a product outside the published product response"); },
  } as never;
  const data = await loadHomepageData(client);
  assert.equal(data.categories.data.length, 0);
  assert.equal(data.all.data.length, 0);
  assert.equal(data.newIn.data.length, 0);
  assert.equal(data.heroProduct, null);
  assert.equal(productRequests.length, 2);
});

test("catalogue query parsing enforces contract limits and rejects unknown values", () => {
  const q = parseCatalogueQuery({ q: "  linen  ", size: "M", color: "Olive", inStock: "true", sort: "price_asc" });
  assert.deepEqual(q, { q: "linen", size: "M", color: "Olive", inStock: true, sort: "price_asc" });
  assert.equal(parseCatalogueQuery({ sort: "price; drop" }).sort, undefined);
  assert.equal(parseCatalogueQuery({ inStock: "yes" }).inStock, undefined);
  assert.equal(parseCatalogueQuery({ q: "x".repeat(500) }).q?.length, 120);
  assert.equal(parseCatalogueQuery({ q: ["first", "second"] }).q, "first");
  assert.equal(parseCatalogueQuery({ q: "   " }).q, undefined);
  assert.deepEqual(toProductQuery({ size: "S" }, "women"), { size: "S", category: "women", limit: PAGE_SIZE });
});

test("catalogue links are clean, shareable and chips remove one refinement each", () => {
  assert.equal(catalogueHref("/shop", {}), "/shop");
  assert.equal(catalogueHref("/shop", { q: "silk coat", inStock: true, sort: "newest" }), "/shop?q=silk+coat&inStock=true&sort=newest");
  const query = { q: "coat", size: "M", inStock: true, sort: "price_desc" as const };
  const chips = activeFilters("/shop/women", query);
  assert.deepEqual(chips.map((c) => c.key), ["q", "size", "inStock"]);
  assert.equal(chips[1].removeHref, "/shop/women?q=coat&inStock=true&sort=price_desc");
  assert.equal(hasRefinements({ sort: "newest" }), false);
  assert.equal(hasRefinements({ color: "Olive" }), true);
});

test("sizes sort naturally", () => {
  assert.deepEqual(sortSizes(["XL", "S", "One size", "M", "XS", "L", "M"]), ["XS", "S", "M", "L", "XL", "One size"]);
  assert.deepEqual(sortSizes(["40", "38", "XS"]), ["XS", "38", "40"]);
});

test("variant options reflect stock per colour", () => {
  const p = product([variant("Olive", "S"), variant("Olive", "M", false), variant("Black", "S", false), variant("Black", "M", false)]);
  assert.deepEqual(colourOptions(p).map((c) => [c.value, c.disabled]), [["Olive", false], ["Black", true]]);
  assert.deepEqual(sizeOptions(p, "Olive").map((s) => [s.value, s.disabled]), [["S", false], ["M", true]]);
  assert.deepEqual(sizeOptions(p).map((s) => [s.value, s.disabled]), [["S", false], ["M", true]]);
  assert.equal(resolveVariant(p, "Olive", "M")?.availability.status, "out_of_stock");
  assert.equal(resolveVariant(p, "Olive", undefined), undefined);
  assert.equal(isSoldOut(p), false);
  assert.equal(isSoldOut(product([variant("Black", "S", false)])), true);
});

test("default selection picks an in-stock colour and never guesses the size", () => {
  const p = product([variant("Black", "S", false), variant("Olive", "S"), variant("Olive", "M")]);
  assert.deepEqual(defaultSelection(p), { colour: "Olive", size: undefined });
  const oneSize = product([variant("Ivory", "One size")]);
  assert.deepEqual(defaultSelection(oneSize), { colour: "Ivory", size: "One size" });
});

test("price range and facets", () => {
  const p = product([variant("Olive", "M", true, 1200000), variant("Olive", "XL", true, 1350000)]);
  assert.deepEqual(priceRange(p), { min: 1200000, max: 1350000 });
  const facets = facetsFrom([p, product([variant("Black", "S")])]);
  assert.deepEqual(facets.sizes, ["S", "M", "XL"]);
  assert.deepEqual(facets.colours.map((c) => c.value), ["Black", "Olive"]);
});

test("product JSON-LD maps offers and cannot break out of its script tag", () => {
  const p = product([variant("Olive", "M", true, 2500050), variant("Olive", "L", false)], "Shirt </script><script>alert(1)</script>");
  const data = productJsonLd(p, "https://example.invalid/products/test-shirt");
  assert.equal(data.offers[0].price, "25000.50");
  assert.equal(data.offers[0].priceCurrency, "NGN");
  assert.equal(data.offers[1].availability, "https://schema.org/OutOfStock");
  const html = serializeJsonLd(data);
  assert.doesNotMatch(html, /<\/script>/i);
  assert.deepEqual(JSON.parse(html).name, p.name);
});

test("variant picker starts by asking for a size and marks sold-out sizes", () => {
  const p = product([variant("Olive", "S"), variant("Olive", "M", false, 1100000)]);
  const html = renderToStaticMarkup(<VariantPicker product={p} />);
  assert.match(html, /<legend[^>]*>Size · Olive<\/legend>/);
  assert.match(html, /id="size-M"[^>]*disabled=""/);
  assert.match(html, /role="status"[^>]*><span>Select a size\.<\/span>/);
  assert.match(html, />Select a size<\/button>/);
  assert.match(html, /From.*₦10,000/);
  assert.doesNotMatch(html, /id="size-S"[^>]*checked=""/);
});
