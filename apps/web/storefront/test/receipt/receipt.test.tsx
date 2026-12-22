import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderReceipt } from "../../src/components/receipt/order-receipt";
import { ApiError } from "../../src/lib/api/errors";
import { createMockApi, MOCK_GUEST_TOKEN, mockVariantId } from "../support/mock-api/api";
import type { GuestOrder, StorefrontApi } from "../../src/lib/api/types";
import { receiptHref } from "../../src/lib/checkout/receipt-link";
import { establishReceiptCookie, receiptCookieName, receiptCookieOptions, receiptCookieTokenForReference } from "../../src/lib/checkout/session";
import { loadGuestOrder, tokenFromFragment } from "../../src/lib/receipt/access";
import { formatOrderDate, receiptFilename, receiptHtml } from "../../src/lib/receipt/document";
import { refreshReceipt, requestGuestOrder } from "../../src/lib/receipt/request";
import { loadGuestOrderFromAuthorization } from "../../src/lib/receipt/server";

let seq = 0;
const mock = () => createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => `tok${++seq}`.padEnd(64, "z") });
const T = (c: string) => c.repeat(40);
const notFound = () => new ApiError({ status: 404, code: "GUEST_ORDER_NOT_FOUND", message: "Order not found" });

test("receipt action links contain no token while private shared fragments remain readable", () => {
  const href = receiptHref("AUR-1");
  assert.equal(href, "/receipt/AUR-1", "the server action result has no receipt token");
  assert.equal(tokenFromFragment("#t=" + T("a")), T("a"));
  assert.equal(tokenFromFragment(""), null);
  assert.equal(tokenFromFragment("#token=" + T("a")), null);
  assert.equal(tokenFromFragment("#t=short"), null);
  assert.equal(tokenFromFragment("#t=" + encodeURIComponent("has space " + T("a"))), null);
});

test("a working private link shows the order; malformed input never reaches the API", async () => {
  const preset = await loadGuestOrder(mock(), "AUR-MOCK-PAID", MOCK_GUEST_TOKEN);
  assert.ok(preset.status === "ok" && preset.order.productPayment.status === "succeeded");

  const api = mock();
  const created = await api.createCheckout(
    {
      items: [{ variantId: mockVariantId(0, 0), quantity: 1 }],
      customer: { name: "Ada", email: "ada@example.com", phone: "08031234567", deliveryAddress: { line1: "1 Way", city: "Lekki", state: "Lagos", country: "NG" } },
      acceptedPolicyVersionId: "00000000-0000-4000-8000-0000000000aa",
      policyAccepted: true,
    },
    "key-receipt",
  );
  assert.ok("guestAccessToken" in created);
  const load = await loadGuestOrder(api, created.orderReference, created.guestAccessToken);
  assert.equal(load.status, "ok");
  assert.ok(load.status === "ok" && load.order.orderReference === created.orderReference);

  // The payment token and another order's reference both behave like an invalid link.
  assert.deepEqual(await loadGuestOrder(api, created.orderReference, created.paymentInitiationToken), { status: "link_invalid" });
  assert.deepEqual(await loadGuestOrder(api, "AUR-MOCK-PAID", created.guestAccessToken), { status: "link_invalid" });

  const untouched: StorefrontApi = { ...api, getGuestOrder: () => assert.fail("must not call the API") };
  for (const [ref, token] of [["../admin", T("a")], ["AUR-1", "short"], [42, T("a")], ["AUR-1", null]] as const) {
    assert.deepEqual(await loadGuestOrder(untouched, ref, token), { status: "link_invalid" });
  }
});

test("expired, revoked and replaced links are discreet; a reissued link works", async () => {
  const base = mock();
  const order = (await base.getGuestOrder("AUR-MOCK-PAID", MOCK_GUEST_TOKEN)) as GuestOrder;
  const live = new Set([T("n")]); // only the reissued token is valid now
  const api: StorefrontApi = {
    ...base,
    async getGuestOrder(_ref, token) {
      if (!live.has(token)) throw notFound();
      return order;
    },
  };
  assert.deepEqual(await loadGuestOrder(api, "AUR-MOCK-PAID", T("o")), { status: "link_invalid" }, "old link after reissue");
  assert.equal((await loadGuestOrder(api, "AUR-MOCK-PAID", T("n"))).status, "ok", "reissued link");
  live.clear(); // past the 90-day deadline the API answers 404 too
  assert.deepEqual(await loadGuestOrder(api, "AUR-MOCK-PAID", T("n")), { status: "link_invalid" }, "expired link");

  const limited: StorefrontApi = { ...base, getGuestOrder: async () => Promise.reject(new ApiError({ status: 429, code: "RATE_LIMITED", message: "slow down", retryAfterSeconds: 20 })) };
  assert.deepEqual(await loadGuestOrder(limited, "AUR-1", T("a")), { status: "rate_limited", retryAfterSeconds: 20 });
  const down: StorefrontApi = { ...base, getGuestOrder: async () => Promise.reject(new ApiError({ status: 503, code: "SERVICE_UNAVAILABLE", message: "down" })) };
  assert.deepEqual(await loadGuestOrder(down, "AUR-1", T("a")), { status: "unavailable" });
});

test("two orders in one browser keep separate receipt cookies and reject cross-order credentials", async () => {
  const api = mock();
  const checkout = async (key: string) => api.createCheckout({
    items: [{ variantId: mockVariantId(0, 0), quantity: 1 }],
    customer: {
      name: "Ada", email: "ada@example.com", phone: "08031234567",
      deliveryAddress: { line1: "1 Way", city: "Lekki", state: "Lagos", country: "NG" },
    },
    acceptedPolicyVersionId: "00000000-0000-4000-8000-0000000000aa",
    policyAccepted: true,
  }, key);
  const first = await checkout("receipt-order-one");
  const second = await checkout("receipt-order-two");
  assert.ok("guestAccessToken" in first && "guestAccessToken" in second);

  const now = Date.now();
  const cookieJar = new Map<string, string>();
  const cookieOptions = new Map<string, ReturnType<typeof receiptCookieOptions>>();
  for (const created of [first, second]) {
    if (!("guestAccessToken" in created)) continue;
    const session = {
      orderReference: created.orderReference,
      guestAccessToken: created.guestAccessToken,
      paymentInitiationToken: created.paymentInitiationToken,
      issuedAt: now,
    };
    establishReceiptCookie((name, value, options) => {
      cookieJar.set(name, value);
      cookieOptions.set(name, options);
    }, session, true, now, now);
  }

  assert.notEqual(receiptCookieName(first.orderReference), receiptCookieName(second.orderReference));
  assert.equal(cookieOptions.get(receiptCookieName(first.orderReference))?.path, `/api/receipt/${first.orderReference}`);
  assert.equal(cookieOptions.get(receiptCookieName(second.orderReference))?.path, `/api/receipt/${second.orderReference}`);
  for (const created of [first, second]) {
    if (!("guestAccessToken" in created)) continue;
    const token = receiptCookieTokenForReference((name) => cookieJar.get(name), created.orderReference);
    assert.equal(token, created.guestAccessToken);
    assert.equal((await loadGuestOrderFromAuthorization(created.orderReference, null, () => api, token)).status, "ok");
  }
  const tokenA = receiptCookieTokenForReference((name) => cookieJar.get(name), first.orderReference);
  assert.equal(
    (await loadGuestOrderFromAuthorization(second.orderReference, null, () => api, tokenA)).status,
    "link_invalid",
    "a cookie for one order cannot authorize another order",
  );
  assert.equal(receiptCookieTokenForReference((name) => cookieJar.get(name), "../admin"), undefined);
});

test("the receipt browser request keeps its bearer in a same-origin no-store header", async () => {
  const order = await mock().getGuestOrder("AUR-MOCK-PAID", MOCK_GUEST_TOKEN);
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const result = await requestGuestOrder("AUR-MOCK-PAID", MOCK_GUEST_TOKEN, async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify({ status: "ok", order }), { status: 200 });
  });

  assert.equal(result.status, "ok");
  assert.equal(requestUrl, "/api/receipt/AUR-MOCK-PAID");
  assert.equal(requestInit?.method, "GET");
  assert.equal((requestInit?.headers as Record<string, string>).Authorization, `Bearer ${MOCK_GUEST_TOKEN}`);
  assert.equal(requestInit?.cache, "no-store");
  assert.equal(requestInit?.credentials, "same-origin");
  assert.equal(requestInit?.referrerPolicy, "no-referrer");

  let cookieRequestInit: RequestInit | undefined;
  await requestGuestOrder("AUR-MOCK-PAID", null, async (_input, init) => {
    cookieRequestInit = init;
    return new Response(JSON.stringify({ status: "ok", order }), { status: 200 });
  });
  assert.deepEqual(cookieRequestInit?.headers, {}, "cookie-backed receipt reads do not include the token in the request URL or body");

  let called = false;
  assert.deepEqual(
    await requestGuestOrder("../admin", MOCK_GUEST_TOKEN, async () => {
      called = true;
      return new Response(null, { status: 200 });
    }),
    { status: "link_invalid" },
  );
  assert.equal(called, false, "malformed references never reach the same-origin endpoint");
});

test("cookie-only receipt loading and refresh work without exposing a bearer", async () => {
  const order = await mock().getGuestOrder("AUR-MOCK-PAID", MOCK_GUEST_TOKEN);
  const requestUrls: string[] = [];
  const requestInits: RequestInit[] = [];
  const cookieFetch: typeof fetch = async (input, init) => {
    requestUrls.push(String(input));
    requestInits.push(init ?? {});
    return new Response(JSON.stringify({ status: "ok", order }), { status: 200 });
  };

  const initial = await requestGuestOrder("AUR-MOCK-PAID", null, cookieFetch);
  assert.equal(initial.status, "ok", "initial loading can use the order-scoped HttpOnly cookie");
  let refreshed: Awaited<ReturnType<typeof requestGuestOrder>> | undefined;
  const refreshing: boolean[] = [];
  await refreshReceipt("AUR-MOCK-PAID", null, (value) => (refreshed = value), (value) => refreshing.push(value),
    (reference, token) => requestGuestOrder(reference, token, cookieFetch));

  assert.equal(refreshed?.status, "ok", "refresh reuses the cookie-backed request when no fragment token exists");
  assert.deepEqual(refreshing, [true, false]);
  assert.deepEqual(requestUrls, ["/api/receipt/AUR-MOCK-PAID", "/api/receipt/AUR-MOCK-PAID"]);
  assert.ok(requestInits.every((init) => init.credentials === "same-origin" && JSON.stringify(init.headers) === "{}"));
  assert.doesNotMatch(JSON.stringify(initial), new RegExp(MOCK_GUEST_TOKEN));
  assert.doesNotMatch(JSON.stringify(refreshed), new RegExp(MOCK_GUEST_TOKEN));
});

test("the same-origin receipt route validates bearer credentials and keeps upstream errors discreet", async () => {
  let factoryCalls = 0;
  const api = mock();
  const factory = () => {
    factoryCalls += 1;
    return api;
  };

  for (const authorization of [null, "Basic credential", "Bearer short", `Bearer ${MOCK_GUEST_TOKEN} extra`]) {
    assert.deepEqual(await loadGuestOrderFromAuthorization("AUR-MOCK-PAID", authorization, factory), { status: "link_invalid" });
  }
  assert.equal(factoryCalls, 0, "invalid authorization never constructs or calls the API client");

  const loaded = await loadGuestOrderFromAuthorization("AUR-MOCK-PAID", `Bearer ${MOCK_GUEST_TOKEN}`, factory);
  assert.equal(loaded.status, "ok");
  assert.equal(factoryCalls, 1);
  assert.doesNotMatch(JSON.stringify(loaded), new RegExp(MOCK_GUEST_TOKEN));

  const cookieLoaded = await loadGuestOrderFromAuthorization("AUR-MOCK-PAID", null, factory, MOCK_GUEST_TOKEN);
  assert.equal(cookieLoaded.status, "ok", "the scoped cookie authorizes the receipt without a token-bearing response body");
  assert.doesNotMatch(JSON.stringify(cookieLoaded), new RegExp(MOCK_GUEST_TOKEN));
  assert.deepEqual(await loadGuestOrderFromAuthorization("AUR-MOCK-PAID", null, factory, "short"), { status: "link_invalid" });
  assert.deepEqual(await loadGuestOrderFromAuthorization("AUR-MOCK-PAID", null, factory, T("r")), { status: "link_invalid" }, "revoked or replaced cookie tokens remain invalid at the backend");

  const brokenFactory = () => {
    throw new Error("unavailable");
  };
  assert.deepEqual(
    await loadGuestOrderFromAuthorization("AUR-MOCK-PAID", `Bearer ${MOCK_GUEST_TOKEN}`, brokenFactory),
    { status: "unavailable" },
  );
});

test("the receipt keeps the four statuses separate and the download copy is safe and self-contained", async () => {
  const order = await mock().getGuestOrder("AUR-MOCK-PAID", MOCK_GUEST_TOKEN);
  const html = renderToStaticMarkup(<OrderReceipt order={order} />);
  for (const label of ["Paid", "Payment confirmed", "Preparing your order", "Delivery fee unpaid"]) assert.match(html, new RegExp(label));
  assert.match(html, /Receipt/);
  assert.match(html, /Product total paid/);

  const pending = { ...order, orderStatus: "pending_payment" as const, productPayment: { status: "pending" as const }, deliveryPayment: null };
  const pendingHtml = renderToStaticMarkup(<OrderReceipt order={pending} />);
  assert.match(pendingHtml, /Order status/);
  assert.match(pendingHtml, /Not quoted yet/);
  assert.doesNotMatch(pendingHtml, /Product total paid/);

  const hostile = { ...order, items: [{ ...order.items[0], productName: '<script>alert(1)</script>"' }] };
  const doc = receiptHtml(hostile, { storeName: "Auray", supportEmail: "support@example.invalid" });
  assert.doesNotMatch(doc, /<script>/);
  assert.match(doc, /&lt;script&gt;/);
  assert.doesNotMatch(doc, /src=|href=|mock-guest-token-for-preset-orders/, "no external requests, links or token");
  assert.match(doc, /Delivery fee unpaid/);
  assert.match(doc, /<meta name="referrer" content="no-referrer">/);
  assert.equal(receiptFilename(order), "Auray-receipt-AUR-MOCK-PAID.html");
  assert.equal(receiptFilename(pending), "Auray-order-AUR-MOCK-PAID.html");
  assert.match(formatOrderDate("2026-11-16T10:00:00Z"), /^16 November 2026.*11:00\s?am$/i, "Lagos time, 12-hour clock");
});
