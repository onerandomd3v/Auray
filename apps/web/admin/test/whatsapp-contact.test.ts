import assert from "node:assert/strict";
import test from "node:test";
import { whatsappContactHref } from "../src/orders/whatsapp-contact";

const order = { orderReference: "AUR-ORDER-1", customer: { name: "Ada Obi", whatsapp: "+2348012345678" } };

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

test("pending and other payment states use non-claiming messages and missing numbers are unavailable", () => {
  const pending = whatsappContactHref({ ...order, productPaymentStatus: "pending" });
  assert.match(new URL(pending!).searchParams.get("text") ?? "", /need any assistance/);
  assert.equal(/received your payment/.test(new URL(pending!).searchParams.get("text") ?? ""), false);
  const neutral = whatsappContactHref({ ...order, productPaymentStatus: "refunded" });
  assert.match(new URL(neutral!).searchParams.get("text") ?? "", /contacting you about your Auray order/);
  assert.equal(whatsappContactHref({ orderReference: order.orderReference, productPaymentStatus: "paid", customer: { name: "Ada", whatsapp: null } }), null);
  assert.equal(whatsappContactHref({ ...order, customer: { ...order.customer, whatsapp: "08012345678" }, productPaymentStatus: "paid" }), null);
});
