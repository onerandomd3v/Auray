import assert from "node:assert/strict";
import test from "node:test";
import { buildSitemap, dynamic } from "../../src/app/sitemap";
import type { Category, CategoryQuery, Page, Product, ProductQuery } from "../../src/lib/api/types";

const category = (slug: string): Category => ({ slug, name: slug, description: null, parentSlug: null });
const product = (slug: string): Product => ({
  slug,
  name: slug,
  description: null,
  category: category("women"),
  images: [],
  variants: [],
});

test("sitemap route is dynamic and lists every paginated category and product at the configured origin", async () => {
  assert.equal(dynamic, "force-dynamic");
  const categoryQueries: CategoryQuery[] = [];
  const productQueries: ProductQuery[] = [];
  const client = {
    async listCategories(query: CategoryQuery = {}): Promise<Page<Category>> {
      categoryQueries.push(query);
      return query.cursor
        ? { data: [category("dresses")], meta: { nextCursor: null } }
        : { data: [category("women")], meta: { nextCursor: "category-page-2" } };
    },
    async listProducts(query: ProductQuery = {}): Promise<Page<Product>> {
      productQueries.push(query);
      return query.cursor
        ? { data: [product("second-product")], meta: { nextCursor: null } }
        : { data: [product("first-product")], meta: { nextCursor: "product-page-2" } };
    },
  };

  const entries = await buildSitemap(() => client, "https://store.example.test");
  const urls = entries.map(({ url }) => url);
  for (const path of ["/shop/women", "/shop/dresses", "/products/first-product", "/products/second-product"])
    assert.ok(urls.includes(`https://store.example.test${path}`), `${path} is included`);
  assert.ok(urls.every((url) => url.startsWith("https://store.example.test/")), "no build-time localhost URL is emitted");
  assert.deepEqual(categoryQueries.map(({ limit, cursor }) => [limit, cursor]), [[100, undefined], [100, "category-page-2"]]);
  assert.deepEqual(productQueries.map(({ limit, cursor }) => [limit, cursor]), [[100, undefined], [100, "product-page-2"]]);
});

test("sitemap stops category and product cursor cycles", async () => {
  let categoryCalls = 0;
  let productCalls = 0;
  const client = {
    async listCategories(): Promise<Page<Category>> {
      categoryCalls += 1;
      return { data: [], meta: { nextCursor: "repeat-category-cursor" } };
    },
    async listProducts(): Promise<Page<Product>> {
      productCalls += 1;
      return { data: [], meta: { nextCursor: "repeat-product-cursor" } };
    },
  };

  await buildSitemap(() => client, "https://store.example.test");
  assert.equal(categoryCalls, 2);
  assert.equal(productCalls, 2);
});

test("sitemap bounds category and product pagination", async () => {
  let categoryCalls = 0;
  let productCalls = 0;
  const client = {
    async listCategories(): Promise<Page<Category>> {
      categoryCalls += 1;
      return { data: [], meta: { nextCursor: `category-${categoryCalls}` } };
    },
    async listProducts(): Promise<Page<Product>> {
      productCalls += 1;
      return { data: [], meta: { nextCursor: `product-${productCalls}` } };
    },
  };

  await buildSitemap(() => client, "https://store.example.test");
  assert.equal(categoryCalls, 50);
  assert.equal(productCalls, 50);
});
