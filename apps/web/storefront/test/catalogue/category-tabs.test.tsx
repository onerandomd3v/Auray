import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryTabs } from "../../src/components/catalogue/category-tabs";
import type { Category } from "../../src/lib/api/types";

const categories: Category[] = [
  { slug: "men", name: "Men's Wear", description: null, parentSlug: null },
  { slug: "agbada", name: "Agbada", description: null, parentSlug: "men" },
  { slug: "agbada-classic", name: "Classic Agbada", description: null, parentSlug: "agbada" },
  { slug: "shirts", name: "Shirts", description: null, parentSlug: "men" },
  { slug: "women", name: "Women's Wear", description: null, parentSlug: null },
  { slug: "dresses", name: "Dresses", description: null, parentSlug: "women" },
];

test("shop category navigation shows only primary categories on the collection page", () => {
  const html = renderToStaticMarkup(<CategoryTabs categories={categories} />);
  assert.match(html, /href="\/shop\/men"[^>]*>Men&#x27;s Wear<\/a>/);
  assert.match(html, /href="\/shop\/women"/);
  assert.doesNotMatch(html, />Agbada<\/a>/);
  assert.doesNotMatch(html, />Shirts<\/a>/);
});

test("a primary category page shows its own children and keeps the parent selection", () => {
  const html = renderToStaticMarkup(<CategoryTabs categories={categories} current="men" />);
  const returnLink = html.match(/<a(?=[^>]*aria-label="Return to all primary categories")(?=[^>]*href="\/shop")[^>]*>[\s\S]*?<\/a>/)?.[0];
  assert.ok(returnLink);
  assert.doesNotMatch(returnLink, /aria-current=/, "the return link points to the collection page, not the displayed category page");
  assert.match(returnLink, /Selected primary category:/);
  assert.match(html, /<span aria-current="page" class="sr-only">Men&#x27;s Wear<\/span>/, "the displayed primary category page remains identified to assistive technology");
  assert.doesNotMatch(html, />All categories<\/a>/);
  assert.match(html, /role="group" aria-label="Men&#x27;s Wear subcategories"/);
  assert.equal((html.match(/size-1 rounded-full bg-text-muted/g) ?? []).length, 2);
  assert.ok(html.indexOf("All Men&#x27;s Wear") < html.indexOf("role=\"group\""));
  assert.match(html, /href="\/shop\/agbada"/);
  assert.match(html, /href="\/shop\/shirts"/);
  assert.match(html, /rounded-\[4px\]/);
  assert.match(html, /rounded-pill/);
  assert.doesNotMatch(html, /Women's Wear|Dresses/);
});

test("a subcategory page shows its parent-wide selection and siblings", () => {
  const html = renderToStaticMarkup(<CategoryTabs categories={categories} current="agbada" />);
  const primaryLink = html.match(/<a(?=[^>]*aria-label="Return to all primary categories")(?=[^>]*href="\/shop")[^>]*>/)?.[0];
  assert.ok(primaryLink);
  assert.match(primaryLink, /bg-text text-text-inverse/);
  assert.doesNotMatch(html, />All categories<\/a>/);
  const subcategoryLink = html.match(/<a(?=[^>]*href="\/shop\/agbada")(?=[^>]*aria-current="page")[^>]*>/)?.[0];
  assert.ok(subcategoryLink);
  assert.match(subcategoryLink, /rounded-\[4px\] border-olive bg-olive text-ivory/);
  assert.match(html, /href="\/shop\/shirts"/);
  assert.doesNotMatch(html, /Women's Wear|Dresses/);
});

test("selecting a subcategory also exposes its existing child categories", () => {
  const html = renderToStaticMarkup(<CategoryTabs categories={categories} current="agbada" />);
  assert.match(html, /role="group" aria-label="Agbada subcategories"/);
  assert.match(html, /href="\/shop\/agbada-classic"[^>]*>Classic Agbada<\/a>/);
  assert.match(html, /href="\/shop\/shirts"/);
});
