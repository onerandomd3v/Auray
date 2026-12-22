import assert from "node:assert/strict";
import test from "node:test";
import { FulfilmentService, isDeliveryPaymentTransition, isFulfilmentTransition } from "../../src/commerce/fulfilment.service.js";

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

test("fulfilment and delivery history pages query separate allowlisted event classes", async () => {
  const statements: string[] = [];
  const pool = {
    query: async (sql: string) => {
      statements.push(sql);
      if (sql.startsWith("select 1 from orders")) return { rowCount: 1, rows: [{}] };
      if (sql.startsWith("select 1 from audit_events")) return { rowCount: 1, rows: [{}] };
      const delivery = sql.includes("entity_type in ('delivery_quote','delivery_payment_event')");
      const fulfilment = sql.includes("entity_type='order' and action like 'order.fulfilment.%'");
      return { rowCount: 1, rows: fulfilment || delivery ? [{ id: "123e4567-e89b-42d3-a456-426614174000", at: "2026-12-01T12:30:45.000000Z", action: delivery ? "delivery.payment.recorded" : "order.fulfilment.processing", entityType: delivery ? "delivery_payment_event" : "order" }] : [] };
    },
  };
  const service = new FulfilmentService(pool as never);
  const fulfilment = await service.fulfilmentHistoryPage("ARY-1", 10);
  const delivery = await service.deliveryHistoryPage("ARY-1", 10);
  assert.equal(fulfilment.data[0]?.action, "order.fulfilment.processing");
  assert.match(statements[1] ?? "", /entity_type='order' and action like 'order\.fulfilment\.%'/);
  assert.doesNotMatch(statements[1] ?? "", /delivery_quote|delivery_payment_event/);
  assert.match(statements[3] ?? "", /entity_type in \('delivery_quote','delivery_payment_event'\)/);
  assert.doesNotMatch(statements[3]?.split("from audit_events", 1)[0] ?? "", /details/);
  assert.equal(delivery.data[0]?.entityType, "delivery_payment_event");
});
