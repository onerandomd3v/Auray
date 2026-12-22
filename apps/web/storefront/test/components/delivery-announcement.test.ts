import assert from "node:assert/strict";
import test from "node:test";
import { shouldShowDeliveryAnnouncement } from "../../src/components/layout/delivery-announcement";

test("delivery announcement is hidden only on the storefront homepage", () => {
  assert.equal(shouldShowDeliveryAnnouncement("/"), false);
  assert.equal(shouldShowDeliveryAnnouncement("/shop"), true);
  assert.equal(shouldShowDeliveryAnnouncement("/shop/men"), true);
  assert.equal(shouldShowDeliveryAnnouncement("/policies"), true);
  assert.equal(shouldShowDeliveryAnnouncement(null), true);
});
