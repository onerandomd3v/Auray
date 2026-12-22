import assert from "node:assert/strict";
import test from "node:test";
import { customerReadsUnavailable, formatCustomerDate, formatCustomerMoney, purchaseClassification } from "../../src/customers/presentation";

test("customer kobo formatting preserves large integer precision", () => {
  assert.equal(formatCustomerMoney("123456789012345678901"), "₦1,234,567,890,123,456,789.01");
  assert.equal(formatCustomerMoney("5"), "₦0.05");
  assert.equal(formatCustomerMoney("0"), "₦0.00");
  assert.equal(formatCustomerMoney("-1"), "-₦0.01");
  assert.equal(formatCustomerMoney("-123456789012345678901"), "-₦1,234,567,890,123,456,789.01");
  assert.equal(formatCustomerMoney("1.5"), "Unavailable");
});

test("purchase wording distinguishes zero, one, and returning buyers", () => {
  assert.equal(purchaseClassification(0, false), "No successful purchases");
  assert.equal(purchaseClassification(1, false), "One successful purchase");
  assert.equal(purchaseClassification(2, true), "Returning customer");
  assert.equal(purchaseClassification(2, false), "2 successful purchases");
});

test("customer reporting dates use Africa/Lagos and read gate has a dedicated state", () => {
  assert.match(formatCustomerDate("2026-12-14T00:00:00.000Z"), /1:00/);
  assert.equal(formatCustomerDate(null), "Not available");
  assert.equal(customerReadsUnavailable({ code: "CUSTOMERS_READS_NOT_READY" }), true);
  assert.equal(customerReadsUnavailable(new Error("offline")), false);
});
