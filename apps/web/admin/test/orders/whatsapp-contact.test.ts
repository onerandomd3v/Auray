import assert from "node:assert/strict";
import test from "node:test";
import { profileWhatsappContactHref, whatsappContactHref } from "../../src/orders/whatsapp-contact";

const order = { orderReference: "AUR-ORDER-1", orderStatus: "confirmed", fulfilmentStatus: "processing", customer: { name: "Ada Obi", whatsapp: "+2348012345678" } };

test("WhatsApp contact link validates E.164 and encodes a paid-order message without sensitive order data", () => {
  const href = whatsappContactHref({ ...order, productPaymentStatus: "paid" });
  assert.ok(href);
  const url = new URL(href);
  assert.equal(url.origin, "https://wa.me");
  assert.equal(url.pathname, "/2348012345678");
  assert.match(url.searchParams.get("text") ?? "", /Hi Ada!/);
  assert.match(url.searchParams.get("text") ?? "", /received your payment for order AUR-ORDER-1/);
  assert.equal(/address|receipt|private|note/i.test(url.searchParams.get("text") ?? ""), false);
});

test("pending-payment assistance is only selected for an order still awaiting payment", () => {
  const pending = whatsappContactHref({ ...order, orderStatus: "pending", fulfilmentStatus: "unfulfilled", productPaymentStatus: "pending" });
  assert.match(new URL(pending!).searchParams.get("text") ?? "", /need any assistance/);
  assert.equal(/received your payment/.test(new URL(pending!).searchParams.get("text") ?? ""), false);
  for (const state of ["failed", "cancelled", "refunded", "partially_refunded", "disputed", "on_hold"]) {
    const neutral = whatsappContactHref({ ...order, productPaymentStatus: state });
    const message = new URL(neutral!).searchParams.get("text") ?? "";
    assert.match(message, /contacting you about your Auray order/);
    assert.doesNotMatch(message, /received your payment|arrange delivery|dispatched/);
  }
  const orderOnHold = whatsappContactHref({ ...order, orderStatus: "on_hold", productPaymentStatus: "paid" });
  assert.doesNotMatch(new URL(orderOnHold!).searchParams.get("text") ?? "", /arrange delivery|dispatched/);
});

test("paid orders get delivery messages only while eligible and a separate message after dispatch", () => {
  const delivered = whatsappContactHref({ ...order, fulfilmentStatus: "delivered", productPaymentStatus: "paid" });
  assert.match(new URL(delivered!).searchParams.get("text") ?? "", /contacting you about your Auray order/);
  assert.doesNotMatch(new URL(delivered!).searchParams.get("text") ?? "", /arrange delivery/);
  const dispatched = whatsappContactHref({ ...order, fulfilmentStatus: "dispatched", productPaymentStatus: "paid" });
  assert.match(new URL(dispatched!).searchParams.get("text") ?? "", /has been dispatched/);
  assert.doesNotMatch(new URL(dispatched!).searchParams.get("text") ?? "", /arrange delivery/);
  const cancelled = whatsappContactHref({ ...order, orderStatus: "cancelled", productPaymentStatus: "paid" });
  assert.doesNotMatch(new URL(cancelled!).searchParams.get("text") ?? "", /arrange delivery|dispatched/);
});

test("missing or invalid WhatsApp numbers have no contact link", () => {
  assert.equal(whatsappContactHref({ ...order, productPaymentStatus: "paid", customer: { name: "Ada", whatsapp: null } }), null);
  assert.equal(whatsappContactHref({ ...order, customer: { ...order.customer, whatsapp: "08012345678" }, productPaymentStatus: "paid" }), null);
});

test("accepts valid seven-digit international numbers", () => {
  const href = whatsappContactHref({ ...order, productPaymentStatus: "paid", customer: { name: "Ada", whatsapp: "+6903101" } });
  assert.equal(new URL(href!).pathname, "/6903101");
});

test("general profile WhatsApp contact uses only a neutral message and the supplied profile number", () => {
  const href = profileWhatsappContactHref("+2348012345678");
  assert.ok(href);
  const url = new URL(href);
  assert.equal(url.pathname, "/2348012345678");
  assert.match(url.searchParams.get("text") ?? "", /get in touch/);
  assert.doesNotMatch(url.searchParams.get("text") ?? "", /order|payment|address|receipt|note|spend/i);
  assert.equal(profileWhatsappContactHref(null), null);
  assert.equal(profileWhatsappContactHref("08012345678"), null);
});
