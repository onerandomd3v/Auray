import assert from "node:assert/strict";
import test from "node:test";
import { resolveApiMode } from "../src/lib/api/config";
import { ApiError, errorMessage, parseRetryAfter } from "../src/lib/api/errors";
import { createLiveApi } from "../src/lib/api/http";
import { createMockApi, MOCK_GUEST_TOKEN, mockVariantId } from "../src/lib/api/mock/api";
import { mockProducts } from "../src/lib/api/mock/catalogue";
import type { CheckoutRequest } from "../src/lib/api/types";
import { helpLinks, shopLinks } from "../src/lib/navigation";

const mock = () => createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => "t".repeat(64) });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function rejects(promise: Promise<unknown>, code: string, status: number): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ApiError, "expected ApiError");
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return error;
  }
  assert.fail(`expected ${code}`);
}

const checkout = (overrides: Partial<CheckoutRequest["customer"]> = {}, items = [{ variantId: mockVariantId(0, 0), quantity: 2 }]): CheckoutRequest => ({
  items,
  customer: {
    name: "Ada Guest",
    email: "ada@example.invalid",
    phone: "+2348000000000",
    deliveryAddress: { line1: "1 Sample Road", city: "Lagos", state: "Lagos", country: "NG" },
    ...overrides,
  },
  acceptedPolicyVersionId: "00000000-0000-4000-8000-0000000000aa",
  policyAccepted: true,
});

test("mock catalogue matches the contract shape", async () => {
  const api = mock();
  const page = await api.listProducts({ limit: 100 });
  assert.equal(page.data.length, mockProducts.length);
  assert.equal(page.meta.nextCursor, null);
  for (const product of page.data) {
    assert.ok(product.slug && product.name && product.category.slug);
    assert.ok(product.images.length > 0);
    product.images.forEach((img, i) => assert.equal(img.position, i));
    for (const variant of product.variants) {
      assert.match(variant.id, UUID);
      assert.ok(Number.isSafeInteger(variant.price.amountKobo));
      assert.equal(variant.price.currency, "NGN");
      assert.ok(["in_stock", "out_of_stock"].includes(variant.availability.status));
    }
  }
});

test("mock filters, sorts and paginates with opaque cursors", async () => {
  const api = mock();
  const firstCategories = await api.listCategories({ limit: 2 });
  assert.equal(firstCategories.data.length, 2);
  assert.ok(firstCategories.meta.nextCursor);
  const nextCategories = await api.listCategories({ limit: 2, cursor: firstCategories.meta.nextCursor! });
  assert.equal(nextCategories.data.length, 2);
  assert.notEqual(nextCategories.data[0].slug, firstCategories.data[0].slug);

  const women = await api.listProducts({ category: "women" });
  assert.ok(women.data.length > 0 && women.data.every((p) => p.category.slug === "women"));

  const priced = (await api.listProducts({ sort: "price_asc", limit: 100 })).data.map((p) => p.variants[0].price.amountKobo);
  assert.deepEqual(priced, [...priced].sort((a, b) => a - b));

  const inStockXL = await api.listProducts({ size: "XL", inStock: true, limit: 100 });
  assert.ok(inStockXL.data.every((p) => p.variants.some((v) => v.size === "XL" && v.availability.status === "in_stock")));
  assert.ok(!inStockXL.data.some((p) => p.slug === "olive-agbada"), "XL olive agbada is sold out");

  const first = await api.listProducts({ limit: 3 });
  assert.equal(first.data.length, 3);
  assert.ok(first.meta.nextCursor);
  const second = await api.listProducts({ limit: 3, cursor: first.meta.nextCursor! });
  assert.notEqual(second.data[0].slug, first.data[0].slug);
  await rejects(api.listProducts({ cursor: "not-a-cursor" }), "INVALID_CURSOR", 400);

  const search = await api.listProducts({ q: "black" });
  assert.ok(search.data.every((p) => p.name.toLowerCase().includes("black")));
  assert.equal(await api.getProduct("nope"), null);
});

test("mock preview computes server totals and rejects sold-out lines", async () => {
  const api = mock();
  const preview = await api.previewCheckout([{ variantId: mockVariantId(0, 0), quantity: 2 }]);
  assert.equal(preview.productTotal.amountKobo, 2 * 4500000);
  assert.equal(preview.deliveryChargeExcluded, true);
  assert.match(preview.deliveryDisclosure, /outside this website/);
  // Tailored Black Blazer is fully sold out. Look it up by slug so catalogue order can change.
  const blazer = mockProducts.findIndex((p) => p.slug === "tailored-black-blazer");
  assert.ok(blazer >= 0);
  const error = await rejects(api.previewCheckout([{ variantId: mockVariantId(blazer, 0), quantity: 1 }]), "AVAILABILITY_CHANGED", 409);
  assert.equal(error.fieldErrors[0].variantId, mockVariantId(blazer, 0));
  await rejects(api.previewCheckout([]), "VALIDATION_FAILED", 422);
});

test("mock checkout creates an order once per idempotency key and keeps it private", async () => {
  const api = mock();
  const created = await api.createCheckout(checkout(), "key-1");
  assert.ok("guestAccessToken" in created);
  assert.match(created.orderReference, /^AUR-MOCK-\d+$/);
  assert.equal(created.productPayment.status, "created");
  assert.equal(created.productTotal.amountKobo, 9000000);

  const replay = await api.createCheckout(checkout(), "key-1");
  assert.deepEqual(replay, { orderReference: created.orderReference, recovery: { method: "support" } });

  const order = await api.getGuestOrder(created.orderReference, created.guestAccessToken);
  assert.equal(order.orderStatus, "pending_payment");
  // Wrong token and unknown reference are indistinguishable.
  await rejects(api.getGuestOrder(created.orderReference, "wrong"), "GUEST_ORDER_NOT_FOUND", 404);
  await rejects(api.getGuestOrder("AUR-UNKNOWN", created.guestAccessToken), "GUEST_ORDER_NOT_FOUND", 404);
  assert.equal((await api.getGuestOrder("AUR-MOCK-PAID", MOCK_GUEST_TOKEN)).productPayment.status, "succeeded");
});

test("mock checkout exposes every documented unhappy path", async () => {
  const api = mock();
  const invalid = await rejects(api.createCheckout(checkout({ email: "not-an-email", name: "" }), "k2"), "VALIDATION_FAILED", 422);
  assert.deepEqual(invalid.fieldErrors.map((f) => f.path).sort(), ["customer.email", "customer.name"]);
  const stale = await rejects(api.createCheckout(checkout({ email: "stale-policy@mock.test" }), "k3"), "POLICY_VERSION_STALE", 409);
  assert.equal(stale.problem?.currentPolicy?.version, 1);
  await rejects(api.createCheckout(checkout({ email: "out-of-stock@mock.test" }), "k4"), "AVAILABILITY_CHANGED", 409);
  const limited = await rejects(api.createCheckout(checkout({ email: "rate-limited@mock.test" }), "k5"), "RATE_LIMITED", 429);
  assert.equal(limited.retryAfterSeconds, 30);
  await rejects(api.createCheckout(checkout({ email: "unavailable@mock.test" }), "k6"), "SERVICE_UNAVAILABLE", 503);
  await rejects(api.createCheckout(checkout(), ""), "INVALID_IDEMPOTENCY_KEY", 400);
});

test("mock store info never contains real contact details", async () => {
  const info = await mock().getStoreInfo();
  assert.ok(info);
  assert.match(info.supportEmail ?? "", /\.invalid$/);
  assert.equal(info.supportPhone, null);
  assert.equal(info.whatsapp, null);
});

type Call = { url: string; init: RequestInit };
function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
  }) as typeof fetch;
  return { impl, calls };
}

test("live client unwraps envelopes and builds contract requests", async () => {
  const { impl, calls } = fakeFetch(200, { data: [], meta: { nextCursor: null } });
  const live = createLiveApi("https://api.example.invalid/", impl);
  await live.listProducts({ category: "women", inStock: true, sort: "price_asc" });
  assert.equal(calls[0].url, "https://api.example.invalid/v1/catalog/products?category=women&inStock=true&sort=price_asc");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.match(headers["X-Correlation-ID"], UUID);
  assert.equal(calls[0].init.referrerPolicy, "no-referrer");

  const categories = fakeFetch(200, { data: [], meta: { nextCursor: "next-category" } });
  const categoryPage = await createLiveApi("https://api.example.invalid", categories.impl).listCategories({ limit: 100, cursor: "cursor one" });
  const categoryUrl = new URL(categories.calls[0].url);
  assert.equal(categoryUrl.pathname, "/v1/catalog/categories");
  assert.equal(categoryUrl.searchParams.get("limit"), "100");
  assert.equal(categoryUrl.searchParams.get("cursor"), "cursor one");
  assert.equal(categoryPage.meta.nextCursor, "next-category");

  const order = fakeFetch(200, { data: { orderReference: "AUR-1" } });
  await createLiveApi("https://api.example.invalid", order.impl).getGuestOrder("AUR-1", "secret");
  assert.equal(order.calls[0].url, "https://api.example.invalid/v1/guest/orders/AUR-1");
  assert.equal((order.calls[0].init.headers as Record<string, string>).Authorization, "Bearer secret");
  assert.equal(order.calls[0].init.cache, "no-store");

  const create = fakeFetch(201, { data: { orderReference: "AUR-2" } });
  await createLiveApi("https://api.example.invalid", create.impl).createCheckout(checkout(), "idem-1");
  assert.equal((create.calls[0].init.headers as Record<string, string>)["Idempotency-Key"], "idem-1");
  assert.equal(create.calls[0].init.method, "POST");
});

test("live client reads all categories and maps owner-managed public store information", async () => {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (String(url).includes("/catalog/categories")) {
      const page = calls.filter((call) => call.url.includes("/catalog/categories")).length;
      return new Response(JSON.stringify(page === 1
        ? { data: [{ slug: "women", name: "Women", description: null, parentSlug: null }], meta: { nextCursor: "next" } }
        : { data: [{ slug: "men", name: "Men", description: null, parentSlug: null }], meta: { nextCursor: null } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: { businessName: "Auray", supportEmail: "help@example.test", supportPhone: "+2348000000000", whatsappUrl: "https://wa.me/2348000000000", businessAddress: "Lagos" } }), { status: 200 });
  }) as typeof fetch;
  const live = createLiveApi("http://localhost:4000", impl);
  assert.deepEqual((await live.listCategories()).data.map((category) => category.slug), ["women", "men"]);
  assert.equal(calls.filter((call) => call.url.includes("/catalog/categories")).length, 2);
  const info = await live.getStoreInfo();
  assert.deepEqual(info, { storeName: "Auray", supportEmail: "help@example.test", supportPhone: "+2348000000000", whatsapp: "https://wa.me/2348000000000", supportHours: null });
  assert.ok(calls.some((call) => call.url === "http://localhost:4000/v1/store-info"));
});

test("live client maps Problem Details, 404 products and network failures", async () => {
  const problem = { type: "about:blank", title: "Too many requests", status: 429, code: "RATE_LIMITED", correlationId: "c-1" };
  const limited = fakeFetch(429, problem, { "Retry-After": "12" });
  const error = await rejects(createLiveApi("https://api.example.invalid", limited.impl).getCurrentPolicy(), "RATE_LIMITED", 429);
  assert.equal(error.retryAfterSeconds, 12);
  assert.equal(error.correlationId, "c-1");
  assert.match(errorMessage(error), /12 seconds/);

  const missing = fakeFetch(404, { ...problem, status: 404, code: "NOT_FOUND", title: "Not found" });
  assert.equal(await createLiveApi("https://api.example.invalid", missing.impl).getProduct("x"), null);

  const failing = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  await rejects(createLiveApi("https://api.example.invalid", failing).listCategories(), "NETWORK_ERROR", 0);

  const html = fakeFetch(502, undefined);
  await rejects(createLiveApi("https://api.example.invalid", html.impl).listCategories(), "SERVICE_UNAVAILABLE", 502);
});

test("api mode, retry-after parsing and navigation", () => {
  assert.equal(resolveApiMode({}), "live");
  assert.equal(resolveApiMode({ NODE_ENV: "development", AURAY_API_MODE: "mock" }), "mock");
  assert.equal(resolveApiMode({ AURAY_API_URL: "http://api" }), "live");
  assert.equal(resolveApiMode({ NODE_ENV: "development", AURAY_API_URL: "http://api", AURAY_API_MODE: "mock" }), "mock");
  assert.equal(parseRetryAfter("5"), 5);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 0), 10);
  assert.equal(parseRetryAfter("soon"), null);
  const links = shopLinks([
    { slug: "women", name: "Women", description: null, parentSlug: null },
    { slug: "dresses", name: "Dresses", description: null, parentSlug: "women" },
  ]);
  assert.deepEqual(links.map((l) => l.href), ["/shop", "/shop/women"]);
  assert.deepEqual(helpLinks.map((l) => l.href), ["/policies", "/support"]);
});

test("production reads the compose API origin and never silently serves the mock catalogue", async () => {
  const { apiOrigin, assertApiConfigured, resolveApiMode } = await import("../src/lib/api/config");
  assert.equal(apiOrigin({ AURAY_API_INTERNAL_ORIGIN: "http://api:4000" }), "http://api:4000");
  assert.equal(apiOrigin({ AURAY_API_URL: "https://a.example", AURAY_API_INTERNAL_ORIGIN: "http://api:4000" }), "https://a.example");
  assert.equal(resolveApiMode({ NODE_ENV: "production", AURAY_API_INTERNAL_ORIGIN: "http://api:4000" }), "live");
  assert.equal(resolveApiMode({ NODE_ENV: "production", AURAY_API_MODE: "mock" }), "live");
  assert.throws(() => assertApiConfigured({ NODE_ENV: "production" }), /No API configured/);
  assert.doesNotThrow(() => assertApiConfigured({ NODE_ENV: "production", AURAY_API_INTERNAL_ORIGIN: "http://api:4000" }));
  assert.throws(() => assertApiConfigured({ NODE_ENV: "production", AURAY_API_MODE: "mock" }), /No API configured/);
  assert.doesNotThrow(() => assertApiConfigured({ NODE_ENV: "production", AURAY_API_INTERNAL_ORIGIN: "http://api:4000", AURAY_API_MODE: "mock" }));
  assert.throws(() => assertApiConfigured({ NODE_ENV: "development" }), /No API configured/);
  assert.equal(resolveApiMode({ NODE_ENV: "development" }), "live");
  assert.equal(resolveApiMode({ NODE_ENV: "development", AURAY_API_INTERNAL_ORIGIN: "http://api:4000" }), "live");
  assert.equal(resolveApiMode({ NODE_ENV: "development", AURAY_API_INTERNAL_ORIGIN: "http://api:4000", AURAY_API_MODE: "mock" }), "mock");
  assert.equal(resolveApiMode({ NODE_ENV: "production", AURAY_API_MODE: "mock" }), "live");

  const originalEnv = { NODE_ENV: process.env.NODE_ENV, AURAY_API_MODE: process.env.AURAY_API_MODE, AURAY_API_URL: process.env.AURAY_API_URL, AURAY_API_INTERNAL_ORIGIN: process.env.AURAY_API_INTERNAL_ORIGIN };
  try {
    Reflect.set(process.env, "NODE_ENV", "production");
    process.env.AURAY_API_MODE = "mock";
    delete process.env.AURAY_API_URL;
    delete process.env.AURAY_API_INTERNAL_ORIGIN;
    const storefront = await import("../src/lib/api");
    assert.equal(storefront.mockApi(), null, "mock checkout/payment fixtures are unavailable in production");
    assert.throws(() => storefront.api(), /No API configured/);
  } finally {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else Reflect.set(process.env, key, value);
    }
  }
});
