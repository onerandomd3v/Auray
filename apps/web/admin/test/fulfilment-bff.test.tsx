import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedAdminApiPath } from "../src/server/admin-bff";
import { deliveryPaymentRoute, deliveryQuoteStatusRoute, deliveryQuotesRoute, fulfilmentRoute } from "../src/server/fulfilment-routes";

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
