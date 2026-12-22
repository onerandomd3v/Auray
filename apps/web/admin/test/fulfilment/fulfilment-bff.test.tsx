import assert from "node:assert/strict";
import test from "node:test";
import { adminCookieNames, isAllowedAdminApiPath } from "../../src/server/admin-bff";
import { deliveryPaymentRoute, deliveryQuoteStatusRoute, deliveryQuotesRoute, fulfilmentRoute } from "../../src/server/fulfilment-routes";

const reference = "AUR-ABC123";
const quoteId = "00000000-0000-4000-8000-000000000001";
test("fulfilment routes are narrowly admitted by the admin BFF", () => {
  assert.equal(isAllowedAdminApiPath(`/v1/admin/orders/${reference}/fulfilment`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/orders/${reference}/fulfilment/history`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/orders/${reference}/delivery-quotes`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/orders/${reference}/delivery-quotes/${quoteId}/status`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/orders/${reference}/delivery-payment-events`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/orders/${reference}/payment`), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders?page=1&pageSize=20"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders?page=0"), false);
});

test("BFF rejects malformed fulfilment and off-platform payment inputs before forwarding", async () => {
  const context = { params: Promise.resolve({ orderReference: reference }) };
  const calls: string[] = [];
  const dependencies = { env: { NODE_ENV: "test" as const }, fetcher: async (input: URL | RequestInfo) => { calls.push(String(input)); return new Response(JSON.stringify({ data: {} }), { status: 200 }); } };
  const badFulfilment = await fulfilmentRoute(new Request("https://admin.test/api", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "complete" }) }), context, dependencies);
  assert.equal(badFulfilment.status, 400);
  const badQuote = await deliveryQuotesRoute(new Request("https://admin.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amountKobo: 0 }) }), context, dependencies);
  assert.equal(badQuote.status, 400);
  const foreignCurrencyQuote = await deliveryQuotesRoute(new Request("https://admin.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amountKobo: 100, currency: "USD" }) }), context, dependencies);
  assert.equal(foreignCurrencyQuote.status, 400, "delivery quote requests cannot select a currency other than the fixed NGN contract");
  const badPayment = await deliveryPaymentRoute(new Request("https://admin.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "capture" }) }), context, dependencies);
  assert.equal(badPayment.status, 400);
  const badQuoteStatus = await deliveryQuoteStatusRoute(new Request("https://admin.test/api", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "paid" }) }), { params: Promise.resolve({ orderReference: reference, quoteId }) }, dependencies);
  assert.equal(badQuoteStatus.status, 400);
  assert.equal(calls.length, 0);
});

test("fulfilment BFF forwards a versioned owner transition with session and CSRF credentials", async () => {
  const csrf = "c".repeat(43);
  const session = "s".repeat(43);
  const body = { status: "processing", expectedVersion: "2026-11-19T10:00:00.000Z" };
  let upstreamUrl = "";
  let upstreamHeaders: Headers | undefined;
  let upstreamBody = "";
  const request = new Request(`https://admin.test/api/admin/orders/${reference}/fulfilment`, {
    method: "PATCH",
    headers: { origin: "https://admin.test", "content-type": "application/json", cookie: `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, "x-csrf-token": csrf },
    body: JSON.stringify(body),
  });
  const result = await fulfilmentRoute(request, { params: Promise.resolve({ orderReference: reference }) }, {
    env: { NODE_ENV: "production", ADMIN_API_ORIGIN: "https://api.test", ADMIN_PUBLIC_ORIGIN: "https://admin.test", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true", ADMIN_BFF_KEY_ID: "current", ADMIN_BFF_KEY: "c".repeat(43), ADMIN_CLIENT_ID_HMAC_KEY: "s".repeat(43) },
    fetcher: async (input, init) => { upstreamUrl = String(input); upstreamHeaders = new Headers(init?.headers); upstreamBody = String(init?.body); return new Response(JSON.stringify({ data: { fulfilmentStatus: "processing" } }), { status: 200 }); },
  });
  assert.equal(result.status, 200);
  assert.equal(upstreamUrl, `https://api.test/v1/admin/orders/${reference}/fulfilment`);
  assert.equal(upstreamHeaders?.get("authorization"), `Bearer ${session}`);
  assert.equal(upstreamHeaders?.get("x-csrf-token"), csrf);
  assert.deepEqual(JSON.parse(upstreamBody), body);
  assert.equal(result.headers.get("cache-control"), "no-store");
});
