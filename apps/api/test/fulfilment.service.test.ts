import assert from "node:assert/strict";
import test from "node:test";
import { isDeliveryPaymentTransition, isFulfilmentTransition } from "../src/commerce/fulfilment.service.js";

test("fulfilment transitions are linear and cannot skip or reverse states", () => {
  assert.equal(isFulfilmentTransition("unfulfilled", "processing"), true);
  assert.equal(isFulfilmentTransition("processing", "dispatched"), true);
  assert.equal(isFulfilmentTransition("dispatched", "delivered"), true);
  assert.equal(isFulfilmentTransition("delivered", "returned"), true);
  for (const [from, to] of [["unfulfilled", "dispatched"], ["processing", "delivered"], ["delivered", "processing"], ["returned", "delivered"], ["cancelled", "processing"]])
    assert.equal(isFulfilmentTransition(from!, to!), false);
});

test("manual delivery observations only allow supported non-contradictory transitions", () => {
  assert.equal(isDeliveryPaymentTransition(null, "unpaid"), true);
  assert.equal(isDeliveryPaymentTransition("unpaid", "paid"), true);
  assert.equal(isDeliveryPaymentTransition("unpaid", "waived"), true);
  assert.equal(isDeliveryPaymentTransition("paid", "refunded"), true);
  for (const [from, to] of [["paid", "unpaid"], ["waived", "paid"], ["waived", "refunded"], ["refunded", "paid"], [null, "refunded"]])
    assert.equal(isDeliveryPaymentTransition(from, to!), false);
});
