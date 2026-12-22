import assert from "node:assert/strict";
import { test } from "node:test";
import { InventoryReservationService } from "../../src/inventory/inventory-reservation.service.js";

const checkoutAttemptId = "00000000-0000-4000-8000-000000000001";
const variantId = "00000000-0000-4000-8000-000000000002";
const service = new InventoryReservationService(undefined);

const hasStatus = (expected: number) => (error: unknown) =>
  typeof error === "object" && error !== null && "getStatus" in error &&
  typeof (error as { getStatus?: unknown }).getStatus === "function" &&
  (error as { getStatus(): number }).getStatus() === expected;

test("reservation rejects an invalid checkout attempt identifier before database access", async () => {
  await assert.rejects(service.reserve("invalid", [{ variantId, quantity: 1 }]), hasStatus(400));
});

test("reservation rejects empty carts, duplicate variants, and carts above the contract limit", async () => {
  await assert.rejects(service.reserve(checkoutAttemptId, []), hasStatus(400));
  await assert.rejects(service.reserve(checkoutAttemptId, [
    { variantId, quantity: 1 },
    { variantId: variantId.toUpperCase(), quantity: 2 },
  ]), hasStatus(400));
  await assert.rejects(service.reserve(checkoutAttemptId, Array.from({ length: 51 }, (_, index) => ({
    variantId: `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
    quantity: 1,
  }))), hasStatus(400));
});

test("reservation quantities must be integers from one through ninety-nine", async () => {
  for (const quantity of [0, -1, 1.5, 100, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(service.reserve(checkoutAttemptId, [{ variantId, quantity }]), hasStatus(400));
  }
});

test("valid reservation input reaches the database dependency", async () => {
  await assert.rejects(service.reserve(checkoutAttemptId, [{ variantId, quantity: 99 }]), hasStatus(500));
});
