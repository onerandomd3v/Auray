/**
 * Customer journeys end to end through the storefront's own layers (mock API): browse, bag, checkout,
 * payment outcome, private receipt. Plus private-page cache protection, checked at the config level.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import nextConfig from "../../next.config";
import { createMockApi } from "../support/mock-api/api";
import { addToBag, bagCount } from "../../src/lib/cart/bag";
import { refreshBag } from "../../src/lib/cart/refresh";
import { parseCatalogueQuery, toProductQuery } from "../../src/lib/catalogue/query";
import { paymentState } from "../../src/lib/checkout/payment-state";
import { placeOrder } from "../../src/lib/checkout/place-order";
import { receiptHref } from "../../src/lib/checkout/receipt-link";
import type { CheckoutSession } from "../../src/lib/checkout/session";
import { loadGuestOrder } from "../../src/lib/receipt/access";
import { receiptHtml } from "../../src/lib/receipt/document";

let seq = 0;
const mock = () => createMockApi({ resolveImage: (key) => `/m/${key}.webp`, randomToken: () => `journey${++seq}`.padEnd(64, "j") });
const details = { name: "Ada Obi", email: "ada@example.com", phone: "0803 123 4567", line1: "12 Admiralty Way", city: "Lekki", state: "Lagos", country: "NG" };
const httpsOrMock = (url: string) => url === "/checkout/mock-payment" || url.startsWith("https://");

async function shopToPayment(api = mock()) {
  // Browse: the men's category filtered to size L and in stock, as the URL would carry it.
  const query = parseCatalogueQuery({ size: "L", inStock: "true" });
  const page = await api.listProducts(toProductQuery(query, "men"));
  assert.ok(page.data.length > 0);
  const product = (await api.getProduct(page.data[0].slug))!;
  const variant = product.variants.find((v) => v.size === "L" && v.availability.status === "in_stock")!;

  // Bag: two of that piece, priced by the server.
  let bag = addToBag([], { variantId: variant.id, productSlug: product.slug });
  bag = addToBag(bag, { variantId: variant.id, productSlug: product.slug });
  assert.equal(bagCount(bag), 2);
  const priced = await refreshBag(api, bag);
  assert.equal(priced.productTotalKobo, 2 * variant.price.amountKobo);

  // Checkout: order placed, payment started on the server.
  let session: CheckoutSession | null = null;
  const placed = await placeOrder(
    api,
    { lines: bag, details, acceptedPolicyVersionId: (await api.getCurrentPolicy()).versionId, policyAccepted: true, idempotencyKey: crypto.randomUUID() },
    (s) => (session = s),
    httpsOrMock,
  );
  assert.equal(placed.kind, "redirect");
  return { api, session: session as unknown as CheckoutSession, priced };
}

test("journey: browse, bag, checkout, pay, then open the private receipt", async () => {
  const { api, session, priced } = await shopToPayment();
  assert.equal(paymentState(await api.getGuestOrder(session.orderReference, session.guestAccessToken)), "confirming", "a redirect is not payment");

  await api.mockSettlePayment(session.orderReference, session.paymentInitiationToken, "succeeded");
  const order = await api.getGuestOrder(session.orderReference, session.guestAccessToken);
  assert.equal(paymentState(order), "paid");
  assert.equal(order.productTotal.amountKobo, priced.productTotalKobo, "receipt total equals what the bag showed");

  // The confirmation returns a token-free path; the receipt proxy uses the HttpOnly cookie saved at checkout.
  const link = receiptHref(session.orderReference);
  assert.equal(link, `/receipt/${session.orderReference}`);
  const load = await loadGuestOrder(api, session.orderReference, session.guestAccessToken);
  assert.ok(load.status === "ok");
  assert.match(receiptHtml(load.order, null), /Product total paid/);
});

test("journey: a failed payment keeps the order unpaid and the receipt honest", async () => {
  const { api, session } = await shopToPayment();
  await api.mockSettlePayment(session.orderReference, session.paymentInitiationToken, "failed");
  const order = await api.getGuestOrder(session.orderReference, session.guestAccessToken);
  assert.equal(paymentState(order), "not_completed");
  assert.equal(order.orderStatus, "pending_payment");
  assert.doesNotMatch(receiptHtml(order, null), /Product total paid/);
});

test("journey: a delayed confirmation turns paid only once the API says so", async () => {
  let clock = Date.parse("2026-11-19T12:00:00Z");
  const api = createMockApi({ resolveImage: (k) => `/m/${k}.webp`, now: () => new Date(clock), randomToken: () => `late${++seq}`.padEnd(64, "l") });
  const { session } = await shopToPayment(api);
  await api.mockSettlePayment(session.orderReference, session.paymentInitiationToken, "delayed");
  assert.equal(paymentState(await api.getGuestOrder(session.orderReference, session.guestAccessToken)), "confirming");
  clock += 9000;
  assert.equal(paymentState(await api.getGuestOrder(session.orderReference, session.guestAccessToken)), "paid");
});

test("journey: stock that sells out before checkout sends the shopper back to the bag", async () => {
  const api = mock();
  const blazer = (await api.getProduct("tailored-black-blazer"))!;
  const bag = addToBag([], { variantId: blazer.variants[0].id, productSlug: blazer.slug });
  const view = await refreshBag(api, bag);
  assert.equal(view.items[0].status, "sold_out");
  assert.equal(view.productTotalKobo, null);
  const placed = await placeOrder(api, { lines: bag, details, acceptedPolicyVersionId: (await api.getCurrentPolicy()).versionId, policyAccepted: true, idempotencyKey: crypto.randomUUID() }, () => assert.fail("no order"), httpsOrMock);
  assert.equal(placed.kind, "unavailable");
});

test("private pages are never cached, indexed or referred, and the public pages are", async () => {
  const rules = await nextConfig.headers!();
  for (const source of ["/checkout", "/checkout/:path*", "/receipt/:path*", "/orders", "/orders/:path*"]) {
    const rule = rules.find((r) => r.source === source);
    assert.ok(rule, `${source} has private headers`);
    const h = Object.fromEntries(rule.headers.map((x) => [x.key, x.value]));
    assert.match(h["Cache-Control"], /no-store/);
    assert.equal(h["Referrer-Policy"], "no-referrer");
    assert.match(h["X-Robots-Tag"], /noindex/);
    assert.match(h["X-Robots-Tag"], /noarchive/);
    assert.equal(h.Pragma, "no-cache");
  }
  assert.ok(!rules.some((r) => r.source.startsWith("/shop") || r.source.startsWith("/products") || r.source === "/policies"), "public pages stay cacheable");

  // Each private page also opts out of static rendering and declares noindex and no-referrer itself.
  const page = (path: string) => readFileSync(new URL(`../../src/app/(site)/${path}`, import.meta.url), "utf8");
  for (const path of ["checkout/page.tsx", "checkout/return/page.tsx", "receipt/[reference]/page.tsx", "orders/page.tsx", "orders/[reference]/page.tsx"]) {
    const source = page(path);
    assert.match(source, /export const dynamic = "force-dynamic"/, `${path} is dynamic`);
    assert.match(source, /index: false/, `${path} is noindex`);
    assert.match(source, /referrer: "no-referrer"/, `${path} sends no referrer`);
  }
  assert.throws(() => page("checkout/mock-payment/page.tsx"), { code: "ENOENT" }, "the mock payment route is removed");
});
