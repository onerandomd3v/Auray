import assert from "node:assert/strict";
import test from "node:test";
import { CommerceService, type CheckoutInput } from "../../src/commerce/commerce.service.js";
import type { Database } from "../../src/database/database.module.js";

test("checkout retries a Drizzle-wrapped retryable PostgreSQL error", async () => {
  let attempts = 0;
  const wrappedDeadlock = new Error("query failed");
  wrappedDeadlock.cause = { code: "40P01" };
  const terminalError = new Error("terminal test error");
  const database = {
    transaction: async () => {
      attempts += 1;
      throw attempts === 1 ? wrappedDeadlock : terminalError;
    },
  } as unknown as Database;
  const service = new CommerceService(database, undefined as never, undefined as never, undefined as never);
  const input: CheckoutInput = {
    items: [{ variantId: "350e8400-e29b-41d4-a716-446655440002", quantity: 1 }],
    customer: {
      name: "Retry Guest",
      email: "retry@example.invalid",
      phone: "+2348000000000",
      deliveryAddress: { line1: "1 Test Road", city: "Lagos", state: "Lagos", country: "NG" },
    },
    acceptedPolicyVersionId: "350e8400-e29b-41d4-a716-446655440004",
    policyAccepted: true,
  };

  await assert.rejects(service.checkout("retry-test-key", input), (error: unknown) => error === terminalError);
  assert.equal(attempts, 2, "the nested SQLSTATE causes one whole-transaction retry");
});

test("guest token recovery rejects a reason outside the proposed allowlist before authorization", async () => {
  let authorizationCalls = 0;
  const service = new CommerceService(undefined, undefined as never, undefined as never, {
    async authorize() { authorizationCalls += 1; return { actorAdminId: 1, verificationId: "350e8400-e29b-41d4-a716-446655440005" }; },
  });
  await assert.rejects(service.rotateGuestOrderToken("ARY-2026-00001", "opaque-case-reference", "unapproved" as "guest_link_lost"),
    (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 403);
  assert.equal(authorizationCalls, 0);
});
