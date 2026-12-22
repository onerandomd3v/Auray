/**
 * Live-client contract test: the storefront's real HTTP client and flows, run against a fake API that serves
 * the official contract fixtures (docs/fixtures/public-commerce.json, kept in sync with the OpenAPI document
 * by scripts/public-commerce-contract.test.mjs). If the API contract and the storefront drift apart, this fails.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductCard } from "../../src/components/ui/product-card";
import { createLiveApi } from "../../src/lib/api/http";
import { signCheckoutClientIp } from "@auray/checkout-client-ip";
import { customerCredentialsForCheckout } from "../../src/lib/checkout/customer-association";
import { refreshBag } from "../../src/lib/cart/refresh";
import { colourOptions, priceRange } from "../../src/lib/catalogue/variants";
import { placeOrder, startPayment } from "../../src/lib/checkout/place-order";
import type { CheckoutSession } from "../../src/lib/checkout/session";
import { loadCurrentPolicy } from "../../src/lib/policy/load";
import { loadGuestOrder } from "../../src/lib/receipt/access";

// Fixture JSON is read untyped; the storefront types are what the assertions exercise.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const fixtures = JSON.parse(readFileSync(new URL("../../../../../docs/fixtures/public-commerce.json", import.meta.url), "utf8")) as Json;
const created = fixtures.checkout.created.data;
const ORIGIN = "https://api.test";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Seen = { method: string; path: string; search: string; headers: Record<string, string>; body: unknown };

/** A fake NestJS API. `overrides` swap a route's response to exercise error fixtures. */
function fakeApi(overrides: Record<string, () => [number, unknown]> = {}) {
  const seen: Seen[] = [];
  const keys = new Set<string>();
  const fetchImpl = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    seen.push({ method, path: url.pathname, search: url.search, headers, body });
    const reply = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { "Content-Type": status >= 400 ? "application/problem+json" : "application/json", "X-Correlation-ID": headers["x-correlation-id"] } });
    const route = `${method} ${url.pathname.replace(/\/guest\/orders\/[^/]+/, "/guest/orders/:ref").replace(/\/catalog\/products\/[^/]+$/, "/catalog/products/:slug")}`;
    if (overrides[route]) return reply(...overrides[route]());
    switch (route) {
      case "GET /v1/catalog/categories":
        return reply(200, fixtures.catalogue.categoryPage);
      case "GET /v1/catalog/products":
        return reply(200, url.searchParams.get("q") === "nothing" ? fixtures.catalogue.emptyPage : fixtures.catalogue.productPage);
      case "GET /v1/catalog/products/:slug":
        return url.pathname.endsWith(`/${fixtures.catalogue.productDetail.data.slug}`)
          ? reply(200, fixtures.catalogue.productDetail)
          : reply(404, { type: "about:blank", title: "Not Found", status: 404, code: "NOT_FOUND", correlationId: headers["x-correlation-id"] });
      case "GET /v1/policies/current":
        return reply(200, fixtures.policy.current);
      case "POST /v1/checkouts/preview": {
        const unavailable = (body as Json).items.filter((i: Json) => i.variantId !== fixtures.checkout.previewRequest.items[0].variantId);
        if (unavailable.length) return reply(409, { ...fixtures.checkout.availabilityChanged, fieldErrors: unavailable.map((i: Json) => ({ path: "items[0].variantId", code: "OUT_OF_STOCK", variantId: i.variantId })) });
        return reply(200, fixtures.checkout.preview);
      }
      case "POST /v1/checkouts": {
        const key = headers["idempotency-key"];
        if (keys.has(key)) return reply(200, fixtures.checkout.replay);
        keys.add(key);
        return reply(201, fixtures.checkout.created);
      }
      case "POST /v1/guest/orders/:ref/payment":
        return headers.authorization === `Bearer ${created.paymentInitiationToken}`
          ? reply(200, { data: { status: "created", checkoutUrl: "https://checkout.bachs.test/s/abc", expiresAt: "2026-11-19T13:00:00Z" } })
          : reply(404, fixtures.guestOrders.privateNotFound);
      case "GET /v1/guest/orders/:ref":
        return headers.authorization === `Bearer ${created.guestAccessToken}` ? reply(200, fixtures.guestOrders.paymentPending) : reply(404, fixtures.guestOrders.privateNotFound);
      default:
        return reply(404, { type: "about:blank", title: "Not Found", status: 404, code: "NOT_FOUND", correlationId: "x" });
    }
  }) as unknown as typeof fetch;
  return { api: createLiveApi(ORIGIN, fetchImpl), seen };
}

const details = fixtures.checkout.request.customer;
const form = { name: details.name, email: details.email, phone: details.phone, line1: details.deliveryAddress.line1, city: details.deliveryAddress.city, state: details.deliveryAddress.state, country: details.deliveryAddress.country };
const bagLine = { variantId: fixtures.checkout.previewRequest.items[0].variantId, productSlug: fixtures.catalogue.productDetail.data.slug, quantity: 2 };
const order = (overrides: Json = {}) => ({ lines: [bagLine], details: form, acceptedPolicyVersionId: fixtures.policy.current.data.versionId, policyAccepted: true, idempotencyKey: crypto.randomUUID(), ...overrides });
const httpsOnly = (url: string) => new URL(url).protocol === "https:";

test("catalogue responses drive listing, product and card rendering, including real-data gaps", async () => {
  const { api, seen } = fakeApi();
  const categories = await api.listCategories();
  assert.equal(categories.data[0].slug, "shirts");
  const page = await api.listProducts({ category: "shirts", size: "M", inStock: true, sort: "price_asc", limit: 12 });
  assert.equal(page.meta.nextCursor, null);
  assert.equal(seen.at(-1)?.search, "?category=shirts&size=M&inStock=true&sort=price_asc&limit=12");
  assert.equal((await api.listProducts({ q: "nothing" })).data.length, 0);

  const product = await api.getProduct("cotton-shirt");
  assert.ok(product);
  assert.deepEqual(priceRange(product), { min: 1250000, max: 1250000 });
  assert.deepEqual(colourOptions(product).map((c) => c.value), ["Blue"]);
  assert.equal(await api.getProduct("missing-piece"), null, "404 means not found, not an error");

  // The real API omits colorCode when unset and products may have no images yet.
  const bare = {
    ...product,
    images: [],
    variants: product.variants.map((v) => {
      const copy = { ...v };
      delete copy.colorCode;
      return copy;
    }),
  };
  assert.equal(colourOptions(bare)[0].swatch, undefined);
  const html = renderToStaticMarkup(<ProductCard href="/products/x" name="Bare" fromPriceKobo={100} image={null} />);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /Bare/);
});

test("the bag is priced by the preview endpoint, and stock races come back as sold-out lines", async () => {
  const { api, seen } = fakeApi();
  const bag = await refreshBag(api, [bagLine, { ...bagLine, variantId: fixtures.catalogue.productDetail.data.variants[1].id, quantity: 1 }]);
  assert.deepEqual(
    bag.items.map((i) => i.status),
    ["available", "sold_out"],
  );
  assert.equal(bag.productTotalKobo, 2500000);
  assert.match(bag.deliveryDisclosure ?? "", /outside this website/);
  const preview = seen.find((s) => s.path === "/v1/checkouts/preview");
  assert.deepEqual(preview?.body, { items: [{ variantId: bagLine.variantId, quantity: 2 }] }, "only ids and quantities, never prices");
});

test("checkout: idempotent create, server-side payment start, safe headers and no token in any URL", async () => {
  const { api, seen } = fakeApi();
  let session: CheckoutSession | null = null;
  const input = order();
  const proof = signCheckoutClientIp("203.0.113.7", input.idempotencyKey, {}, {
    NODE_ENV: "test",
    CHECKOUT_CLIENT_IP_HMAC_KEYS: JSON.stringify({ current: Buffer.alloc(32, 4).toString("base64url") }),
    CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "current",
  } as NodeJS.ProcessEnv)!;
  const result = await placeOrder(api, input, (s) => (session = s), httpsOnly, "203.0.113.7", undefined, proof);
  assert.deepEqual(result, { kind: "redirect", url: "https://checkout.bachs.test/s/abc", orderReference: "AUR-SAMPLE-0001" });
  assert.equal((session as CheckoutSession | null)?.paymentInitiationToken, created.paymentInitiationToken);

  const create = seen.find((s) => s.path === "/v1/checkouts")!;
  assert.equal(create.headers["idempotency-key"], input.idempotencyKey);
  assert.equal(create.headers["x-auray-checkout-client-ip"], "203.0.113.7", "shopper address is carried in a signed proof for per-shopper rate limits");
  assert.equal(create.headers["cf-connecting-ip"], undefined, "the Storefront does not forward a spoofable forwarding header");
  assert.equal(create.headers.authorization, undefined);
  assert.deepEqual(Object.keys(create.body as Json).sort(), ["acceptedPolicyVersionId", "customer", "items", "policyAccepted"]);
  const pay = seen.find((s) => s.path.endsWith("/payment"))!;
  assert.equal(pay.body, undefined, "payment start has an empty body");
  for (const s of seen) {
    assert.match(s.headers["x-correlation-id"], UUID);
    assert.ok(!(s.path + s.search).includes(created.guestAccessToken) && !(s.path + s.search).includes(created.paymentInitiationToken), "tokens never in URLs");
  }

  // Same key again: the API replays only the reference; no new session is saved.
  let saves = 0;
  assert.deepEqual(await placeOrder(api, { ...input }, () => saves++, httpsOnly), { kind: "replay", orderReference: "AUR-SAMPLE-0001" });
  assert.equal(saves, 0);
  // Spoofed or malformed shopper addresses are not forwarded.
  await placeOrder(api, order(), () => {}, httpsOnly, "not-an-ip");
  assert.equal(seen.filter((s) => s.path === "/v1/checkouts").at(-1)?.headers["cf-connecting-ip"], undefined);
  // A non-https payment URL is never followed.
  assert.equal((await startPayment(api, "AUR-SAMPLE-0001", created.paymentInitiationToken, () => false)).kind, "payment_pending");
});

test("customer credentials are omitted when the checkout IP proof cannot be signed", () => {
  const credentials = { session: "s".repeat(43), bffKey: "k".repeat(43), bffKeyId: "current" };
  assert.equal(customerCredentialsForCheckout(credentials, undefined), undefined);
  assert.equal(customerCredentialsForCheckout(credentials, signCheckoutClientIp(undefined, "key", credentials, { NODE_ENV: "test" })), undefined);
  assert.equal(customerCredentialsForCheckout(credentials, signCheckoutClientIp("203.0.113.7", "key", credentials, { NODE_ENV: "test" })), undefined);
  const proof = signCheckoutClientIp("203.0.113.7", "key", credentials, {
    NODE_ENV: "test",
    CHECKOUT_CLIENT_IP_HMAC_KEYS: JSON.stringify({ current: Buffer.alloc(32, 9).toString("base64url") }),
    CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "current",
  });
  assert.ok(proof);
  assert.deepEqual(customerCredentialsForCheckout(credentials, proof), credentials);
});

test("checkout error fixtures map to recoverable states", async () => {
  const cases: Array<[string, Json, string]> = [
    ["availabilityChanged", fixtures.checkout.availabilityChanged, "unavailable"],
    ["validationError", fixtures.checkout.validationError, "invalid"],
    ["inProgressError", fixtures.checkout.inProgressError, "in_progress"],
    ["staleError", fixtures.policy.staleError, "policy_changed"],
  ];
  for (const [name, problem, kind] of cases) {
    const { api } = fakeApi({ "POST /v1/checkouts": () => [problem.status, problem] });
    const result = await placeOrder(api, order(), () => assert.fail(`${name}: no session`), httpsOnly);
    assert.equal(result.kind, kind, name);
    if (result.kind === "invalid") assert.deepEqual(result.errors, { email: "Enter a valid email address." });
    if (result.kind === "policy_changed") assert.equal(result.policy?.version, 3, "current policy reloaded");
  }
  const { api } = fakeApi({ "POST /v1/checkouts": () => [429, { type: "about:blank", title: "Too Many Requests", status: 429, code: "RATE_LIMITED", correlationId: "x" }] });
  assert.equal((await placeOrder(api, order(), () => {}, httpsOnly)).kind, "error");
});

test("policy and private order reads follow the contract, including the discreet 404", async () => {
  const { api, seen } = fakeApi();
  const policy = await loadCurrentPolicy(api);
  assert.ok(policy.status === "published" && policy.policy.version === 3);
  assert.deepEqual(await loadCurrentPolicy(fakeApi({ "GET /v1/policies/current": () => [404, { type: "about:blank", title: "Not Found", status: 404, code: "NOT_FOUND", correlationId: "x" }] }).api), { status: "none" });

  const ok = await loadGuestOrder(api, "AUR-SAMPLE-0001", created.guestAccessToken);
  assert.ok(ok.status === "ok" && ok.order.productPayment.status === "pending");
  assert.equal(seen.at(-1)?.headers.authorization, `Bearer ${created.guestAccessToken}`);
  assert.deepEqual(await loadGuestOrder(api, "AUR-SAMPLE-0001", created.paymentInitiationToken), { status: "link_invalid" });
});

test("a hung API times out as a network error instead of hanging the page", async () => {
  const neverFetch = ((_: string, init: RequestInit) =>
    new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as unknown as typeof fetch;
  const { createHttpClient } = await import("../../src/lib/api/http");
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => realTimeout.call(AbortSignal, 20);
  try {
    const { request } = createHttpClient(ORIGIN, neverFetch);
    await assert.rejects(request("/catalog/categories"), (e: unknown) => (e as { code?: string }).code === "NETWORK_ERROR");
  } finally {
    AbortSignal.timeout = realTimeout;
  }
});
