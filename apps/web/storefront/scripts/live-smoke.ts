/**
 * Read-only smoke check of the storefront's live client against a running NestJS API.
 *
 *   AURAY_API_URL=http://localhost:4000 pnpm --filter @auray/storefront smoke:live
 *
 * It lists categories and products, opens one product, reads the published policy and prices one in-stock
 * variant with POST /checkouts/preview (advisory, reserves nothing). It never creates orders or starts payments,
 * never prints personal data or tokens, and exits non-zero on the first failure.
 */
import { createLiveApi } from "../src/lib/api/http";
import { ApiError } from "../src/lib/api/errors";

const base = process.env.AURAY_API_URL;
if (!base) {
  console.error("Set AURAY_API_URL to the API origin, for example http://localhost:4000");
  process.exit(2);
}

const api = createLiveApi(base);
const step = async <T>(name: string, run: () => Promise<T>, describe: (value: T) => string): Promise<T> => {
  try {
    const value = await run();
    console.log(`ok   ${name}: ${describe(value)}`);
    return value;
  } catch (error) {
    const detail = error instanceof ApiError ? `${error.status} ${error.code} (correlation ${error.correlationId ?? "n/a"})` : "unexpected error";
    console.error(`FAIL ${name}: ${detail}`);
    process.exit(1);
  }
};

async function main() {
  const categories = await step("categories", () => api.listCategories(), (p) => `${p.data.length} active`);
  const products = await step("products", () => api.listProducts({ limit: 12 }), (p) => `${p.data.length} on the first page, more: ${p.meta.nextCursor ? "yes" : "no"}`);
  if (categories.data[0]) await step("category filter", () => api.listProducts({ category: categories.data[0].slug, limit: 1 }), (p) => `${p.data.length} in "${categories.data[0].slug}"`);
  const first = products.data[0];
  if (!first) {
    console.log("skip product, preview: no published products yet");
  } else {
    const product = await step("product", () => api.getProduct(first.slug), (p) => (p ? `${p.slug}: ${p.variants.length} variants, ${p.images.length} images` : "not found"));
    const variant = product?.variants.find((v) => v.availability.status === "in_stock");
    if (variant) {
      await step("preview", () => api.previewCheckout([{ variantId: variant.id, quantity: 1 }]), (p) => `total ${p.productTotal.amountKobo} kobo, delivery excluded: ${p.deliveryChargeExcluded}`);
    } else console.log("skip preview: no in-stock variant on the first product");
  }
  await step("policy", () => api.getCurrentPolicy(), (p) => `version ${p.version}, published ${p.publishedAt}`);
  console.log("Live API smoke check passed.");
}

void main();
