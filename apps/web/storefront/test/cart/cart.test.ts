import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../../src/lib/api/errors";
import { createMockApi, mockVariantId } from "../support/mock-api/api";
import { mockProducts } from "../support/mock-api/catalogue";
import type { StorefrontApi } from "../../src/lib/api/types";
import { addToBag, bagCount, MAX_BAG_LINES, MAX_LINE_QUANTITY, removeLines, sanitizeBag, setLineQuantity } from "../../src/lib/cart/bag";
import { refreshBag } from "../../src/lib/cart/refresh";

const mock = () => createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => "t".repeat(64) });
const index = (slug: string) => mockProducts.findIndex((p) => p.slug === slug);
const line = (slug: string, variant = 0, quantity = 1) => ({ variantId: mockVariantId(index(slug), variant), productSlug: slug, quantity });

test("stored bags are sanitised: bad lines dropped, duplicates merged, quantities clamped", () => {
  const id = mockVariantId(0, 0);
  const bag = sanitizeBag([
    { variantId: id, productSlug: "draped-headwrap-set", quantity: 2 },
    { variantId: id.toUpperCase(), productSlug: "draped-headwrap-set", quantity: 3 },
    { variantId: "not-a-uuid", productSlug: "x", quantity: 1 },
    { variantId: mockVariantId(1, 0), productSlug: "../etc", quantity: 1 },
    { variantId: mockVariantId(2, 0), productSlug: "silk-statement-coat", quantity: 0 },
    { variantId: mockVariantId(3, 0), productSlug: "olive-agbada", quantity: 500, unitPrice: 1 },
    null,
    "junk",
  ]);
  assert.deepEqual(bag, [
    { variantId: id, productSlug: "draped-headwrap-set", quantity: 5 },
    { variantId: mockVariantId(3, 0), productSlug: "olive-agbada", quantity: MAX_LINE_QUANTITY },
  ]);
  assert.ok(!("unitPrice" in bag[1]), "client prices are never kept");
  assert.deepEqual(sanitizeBag("[]"), []);
  assert.equal(sanitizeBag(Array.from({ length: 80 }, (_, i) => ({ variantId: mockVariantId(0, i), productSlug: "a", quantity: 1 }))).length, MAX_BAG_LINES);
});

test("bag edits add, merge, update and remove lines", () => {
  let bag = addToBag([], { variantId: mockVariantId(0, 0), productSlug: "draped-headwrap-set" });
  bag = addToBag(bag, { variantId: mockVariantId(0, 0), productSlug: "draped-headwrap-set" });
  bag = addToBag(bag, { variantId: mockVariantId(1, 0), productSlug: "lacquered-leather-jacket" });
  assert.equal(bag.length, 2);
  assert.equal(bagCount(bag), 3);
  bag = setLineQuantity(bag, mockVariantId(0, 0), 7);
  assert.equal(bag[0].quantity, 7);
  bag = setLineQuantity(bag, mockVariantId(0, 0), 0);
  assert.equal(bag.length, 1, "a quantity below 1 drops the line");
  assert.deepEqual(removeLines(bag, [mockVariantId(1, 0)]), []);
});

test("refresh prices lines on the server and ignores any price sent from the browser", async () => {
  const view = await refreshBag(mock(), [{ ...line("olive-agbada", 1, 2), unitPriceKobo: 1 }]);
  const [item] = view.items;
  assert.equal(item.status, "available");
  assert.equal(item.name, "Olive Agbada");
  assert.equal(item.size, "L");
  assert.equal(item.unitPriceKobo, 12000000);
  assert.equal(item.lineTotalKobo, 24000000);
  assert.equal(view.productTotalKobo, 24000000);
  assert.equal(view.hasUnavailable, false);
  assert.match(view.deliveryDisclosure ?? "", /outside this website/);
});

test("refresh marks sold-out and vanished lines and leaves them out of the total", async () => {
  const view = await refreshBag(mock(), [
    line("draped-headwrap-set", 0),
    line("tailored-black-blazer", 0),
    { variantId: mockVariantId(0, 0).replace(/.$/, "f"), productSlug: "draped-headwrap-set", quantity: 1 },
    { variantId: mockVariantId(0, 1), productSlug: "a-retired-piece", quantity: 1 },
  ]);
  assert.deepEqual(
    view.items.map((i) => i.status),
    ["available", "sold_out", "removed", "removed"],
  );
  assert.equal(view.items[1].unitPriceKobo, null);
  assert.equal(view.productTotalKobo, 4500000);
  assert.equal(view.hasUnavailable, true);
});

test("refresh handles stock that sells out between lookup and pricing (409) by pricing the rest", async () => {
  const base = mock();
  const raced = mockVariantId(index("olive-agbada"), 0);
  let calls = 0;
  const api: StorefrontApi = {
    ...base,
    async previewCheckout(items) {
      calls++;
      if (items.some((i) => i.variantId === raced)) {
        throw new ApiError({ status: 409, code: "AVAILABILITY_CHANGED", message: "Cart availability changed", fieldErrors: [{ path: "items[1].variantId", code: "OUT_OF_STOCK", variantId: raced }] });
      }
      return base.previewCheckout(items);
    },
  };
  const view = await refreshBag(api, [line("draped-headwrap-set", 0), line("olive-agbada", 0)]);
  assert.equal(calls, 2);
  assert.deepEqual(
    view.items.map((i) => i.status),
    ["available", "sold_out"],
  );
  assert.equal(view.productTotalKobo, 4500000);
});

test("refresh surfaces outages and empty bags need no API call", async () => {
  const base = mock();
  const down: StorefrontApi = {
    ...base,
    async previewCheckout() {
      throw new ApiError({ status: 503, code: "SERVICE_UNAVAILABLE", message: "Service temporarily unavailable" });
    },
  };
  await assert.rejects(refreshBag(down, [line("draped-headwrap-set", 0)]), (e: unknown) => e instanceof ApiError && e.status === 503);
  const empty = await refreshBag(down, []);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.productTotalKobo, null);
});
