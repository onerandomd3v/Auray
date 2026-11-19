import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderReceipt } from "../src/components/receipt/order-receipt";
import { ApiError } from "../src/lib/api/errors";
import { createMockApi, MOCK_GUEST_TOKEN, mockVariantId } from "../src/lib/api/mock/api";
import type { GuestOrder, StorefrontApi } from "../src/lib/api/types";
import { receiptHref } from "../src/lib/checkout/receipt-link";
import { loadGuestOrder, tokenFromFragment } from "../src/lib/receipt/access";
import { formatOrderDate, receiptFilename, receiptHtml } from "../src/lib/receipt/document";

let seq = 0;
const mock = () => createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => `tok${++seq}`.padEnd(64, "z") });
const T = (c: string) => c.repeat(40);
const notFound = () => new ApiError({ status: 404, code: "GUEST_ORDER_NOT_FOUND", message: "Order not found" });

test("the token is read only from the #t= fragment the checkout link uses", () => {
  const href = receiptHref("AUR-1", T("a"));
  assert.equal(tokenFromFragment(href.slice(href.indexOf("#"))), T("a"));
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
