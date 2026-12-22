import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { ConflictException, Module, NotFoundException } from "@nestjs/common";
import { CheckoutController } from "../../src/commerce/checkout.controller.js";
import { CommerceService } from "../../src/commerce/commerce.service.js";
import { createApiApplication } from "../../src/main.js";
import { signCheckoutClientIp } from "@auray/checkout-client-ip";

let checkoutResult: Record<string, unknown>;
const calls = { preview: 0, checkout: 0, guestOrder: 0, rateLimit: 0 };
let previewUnavailable = false;
let checkoutRateLimited = false;
const rateLimitAddresses: string[] = [];

const service = {
  preview: async () => {
    calls.preview += 1;
    if (previewUnavailable) throw new ConflictException({
      code: "AVAILABILITY_CHANGED",
      fieldErrors: [{ path: "items[0].variantId", code: "OUT_OF_STOCK", variantId: "350e8400-e29b-41d4-a716-446655440002" }],
    });
    return { items: [], productTotal: { amountKobo: 0, currency: "NGN" }, deliveryChargeExcluded: true, deliveryDisclosure: "Delivery is separate." };
  },
  checkout: async () => { calls.checkout += 1; return checkoutResult; },
  consumeCheckoutRateLimit: async (address: string) => {
    calls.rateLimit += 1;
    rateLimitAddresses.push(address);
    return { allowed: !checkoutRateLimited, retryAfterSeconds: 23 };
  },
  guestOrder: async () => { calls.guestOrder += 1; throw new NotFoundException({ code: "GUEST_ORDER_NOT_FOUND" }); },
};

@Module({
  controllers: [CheckoutController],
  providers: [{ provide: CommerceService, useValue: service }],
})
class CheckoutHttpTestModule {}

test("checkout and guest-order HTTP paths protect private responses and reject untrusted fields", async (context) => {
  calls.preview = 0;
  calls.checkout = 0;
  calls.guestOrder = 0;
  calls.rateLimit = 0;
  rateLimitAddresses.length = 0;
  previewUnavailable = false;
  checkoutRateLimited = false;
  const app = await createApiApplication(CheckoutHttpTestModule);
  await app.listen(0, "127.0.0.1");
  const previousProofKeys = process.env.CHECKOUT_CLIENT_IP_HMAC_KEYS;
  const previousProofActiveId = process.env.CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID;
  process.env.CHECKOUT_CLIENT_IP_HMAC_KEYS = JSON.stringify({ current: Buffer.alloc(32, 3).toString("base64url") });
  process.env.CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID = "current";
  context.after(async () => {
    await app.close();
    if (previousProofKeys === undefined) delete process.env.CHECKOUT_CLIENT_IP_HMAC_KEYS; else process.env.CHECKOUT_CLIENT_IP_HMAC_KEYS = previousProofKeys;
    if (previousProofActiveId === undefined) delete process.env.CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID; else process.env.CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID = previousProofActiveId;
  });
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;
  const capturedLogs: string[] = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    capturedLogs.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stdout.write;
  const valid = {
    items: [{ variantId: "350e8400-e29b-41d4-a716-446655440002", quantity: 1 }],
    customer: {
      name: "Sample Guest",
      email: "guest@example.invalid",
      phone: "+2348000000000",
      phoneRegion: "NG",
      deliveryAddress: { line1: "10 Sample Road", city: "Lagos", state: "Lagos", country: "NG" },
    },
    acceptedPolicyVersionId: "350e8400-e29b-41d4-a716-446655440004",
    policyAccepted: true,
  };

  checkoutResult = { replay: false, data: {
    orderReference: "AUR-350E8400E29B41D4A716446655440001",
    orderStatus: "pending_payment",
    productTotal: { amountKobo: 2500, currency: "NGN" },
    deliveryChargeExcluded: true,
    deliveryDisclosure: "Delivery is quoted and paid separately outside this website.",
    productPayment: { status: "created" },
    guestAccessToken: "opaque-token-that-is-only-returned-on-initial-create-000000",
    paymentInitiationToken: "separate-payment-initiation-token-returned-only-once",
  } };

  try {
  previewUnavailable = true;
  const availability = await fetch(`${base}/checkouts/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ items: valid.items }),
  });
  assert.equal(availability.status, 409);
  const availabilityProblem = await availability.json() as { fieldErrors: Array<{ variantId?: string }> };
  assert.equal(availabilityProblem.fieldErrors[0]!.variantId, "350e8400-e29b-41d4-a716-446655440002");
  previewUnavailable = false;

  const created = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "test-http-key", "cf-connecting-ip": "203.0.113.10" },
    body: JSON.stringify(valid),
  });
  assert.equal(created.status, 201, await created.clone().text());
  assert.equal(created.headers.get("cache-control"), "no-store");
  assert.equal(created.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await created.json() as { data: { paymentInitiationToken: string } }).data.paymentInitiationToken,
    "separate-payment-initiation-token-returned-only-once");
  assert.equal(calls.checkout, 1);
  assert.equal(rateLimitAddresses[0], "127.0.0.1", "unsigned caller forwarding headers do not choose the rate-limit bucket");

  const invalidPhoneRegion = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "invalid-phone-region" },
    body: JSON.stringify({ ...valid, customer: { ...valid.customer, phoneRegion: "ZZ" } }),
  });
  assert.equal(invalidPhoneRegion.status, 422, "the DTO accepts the optional region context only as an ISO region code");
  assert.equal(calls.checkout, 1, "invalid region context never reaches checkout");

  const nationalWhatsapp = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "national-whatsapp", "cf-connecting-ip": "203.0.113.12" },
    body: JSON.stringify({ ...valid, customer: { ...valid.customer, phoneRegion: "GB", whatsapp: "020 7031 3000" } }),
  });
  assert.equal(nationalWhatsapp.status, 201, "the request DTO accepts supported national WhatsApp input with explicit region");
  assert.equal(calls.checkout, 2, "national WhatsApp input reaches the API service after DTO validation");

  const noteAtCodePointLimit = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "note-codepoint-limit" },
    body: JSON.stringify({ ...valid, customer: { ...valid.customer, orderNote: "😀".repeat(500) } }),
  });
  assert.equal(noteAtCodePointLimit.status, 201, "500 Unicode code points pass DTO validation even when they use 1000 UTF-16 code units");
  assert.equal(calls.checkout, 3);

  const oversizedNote = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "note-over-codepoint-limit" },
    body: JSON.stringify({ ...valid, customer: { ...valid.customer, orderNote: "😀".repeat(501) } }),
  });
  assert.equal(oversizedNote.status, 422, "more than 500 Unicode code points fail request validation");
  assert.equal(calls.checkout, 3);

  const nulOrderNote = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "nul-order-note" },
    body: JSON.stringify({ ...valid, customer: { ...valid.customer, orderNote: "call\u0000me" } }),
  });
  assert.equal(nulOrderNote.status, 422, "NUL order notes are rejected as request validation errors before checkout");
  const nulProblem = await nulOrderNote.json() as { code: string; fieldErrors: Array<{ path: string }> };
  assert.equal(nulProblem.code, "VALIDATION_FAILED");
  assert.ok(nulProblem.fieldErrors.some((field) => field.path === "customer.orderNote"), "the validation error identifies the order-note field");
  assert.equal(calls.checkout, 3, "invalid order notes never reach checkout");

  checkoutResult = { replay: true, orderReference: "AUR-350E8400E29B41D4A716446655440001" };
  const replay = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "test-http-key" },
    body: JSON.stringify(valid),
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { data: { orderReference: "AUR-350E8400E29B41D4A716446655440001", recovery: { method: "support" } } });
  assert.equal(replay.headers.get("cache-control"), "no-store");
  assert.equal(replay.headers.get("referrer-policy"), "no-referrer");

  const untrustedPrice = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "untrusted-price" },
    body: JSON.stringify({ ...valid, items: [{ ...valid.items[0], unitPrice: { amountKobo: 1, currency: "NGN" } }] }),
  });
  assert.equal(untrustedPrice.status, 422);
  assert.equal(untrustedPrice.headers.get("cache-control"), "no-store");
  assert.equal(untrustedPrice.headers.get("referrer-policy"), "no-referrer");
  assert.equal(calls.checkout, 4, "DTO validation rejects client prices before checkout service access");

  const subdivisionless = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "subdivisionless-country" },
    body: JSON.stringify({ ...valid, customer: { ...valid.customer, deliveryAddress: { ...valid.customer.deliveryAddress, state: "", country: "AQ" } } }),
  });
  assert.equal(subdivisionless.status, 200, "an assigned country without subdivisions does not require an empty state field");
  assert.equal(calls.checkout, 5);
  const unknownSubdivisionless = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "unknown-subdivisionless-country" },
    body: JSON.stringify({ ...valid, customer: { ...valid.customer, deliveryAddress: { ...valid.customer.deliveryAddress, state: "", country: "ZZ" } } }),
  });
  assert.equal(unknownSubdivisionless.status, 422, "an unknown country cannot use the subdivisionless-state exception");
  assert.equal(calls.checkout, 5);

  checkoutRateLimited = true;
  const throttled = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "rate-limited", "cf-connecting-ip": "203.0.113.11" },
    body: JSON.stringify(valid),
  });
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get("retry-after"), "23");
  assert.equal(throttled.headers.get("cache-control"), "no-store");
  assert.equal(throttled.headers.get("referrer-policy"), "no-referrer");
  const throttledProblem = await throttled.json() as { status: number; code: string };
  assert.equal(throttledProblem.status, 429);
  assert.equal(throttledProblem.code, "RATE_LIMITED");
  assert.equal(calls.checkout, 5, "rate-limited requests never invoke the order transaction");
  assert.equal(rateLimitAddresses.at(-1), "127.0.0.1");

  async function signedGuestCheckout(address: string, idempotencyKey: string) {
    checkoutRateLimited = false;
    const proof = signCheckoutClientIp(address, idempotencyKey, {}, process.env)!;
    return fetch(`${base}/checkouts`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": idempotencyKey, "cf-connecting-ip": "198.51.100.99", ...proof },
      body: JSON.stringify(valid),
    });
  }
  assert.equal([200, 201].includes((await signedGuestCheckout("203.0.113.21", "signed-shopper-21")).status), true);
  assert.equal([200, 201].includes((await signedGuestCheckout("203.0.113.22", "signed-shopper-22")).status), true);
  assert.equal([200, 201].includes((await signedGuestCheckout("203.0.113.21", "signed-shopper-21-repeat")).status), true);
  assert.deepEqual(rateLimitAddresses.slice(-3), ["203.0.113.21", "203.0.113.22", "203.0.113.21"],
    "different shoppers behind the same Storefront receive distinct buckets and repeat requests retain the same bucket");

  const invalidProof = signCheckoutClientIp("203.0.113.23", "invalid-proof", {}, process.env)!;
  const deniedProof = await fetch(`${base}/checkouts`, { method: "POST", headers: {
    "content-type": "application/json", "idempotency-key": "invalid-proof", ...invalidProof,
    "x-auray-checkout-signature": `${invalidProof["X-Auray-Checkout-Signature"].slice(0, -1)}x`,
  }, body: JSON.stringify(valid) });
  assert.equal(deniedProof.status, 400);
  assert.equal(rateLimitAddresses.at(-1), "127.0.0.1", "invalid proof consumes only the socket peer bucket");
  const missingCustomerProof = await fetch(`${base}/checkouts`, { method: "POST", headers: {
    "content-type": "application/json", "idempotency-key": "missing-customer-proof", "x-customer-session": "session",
  }, body: JSON.stringify(valid) });
  assert.equal(missingCustomerProof.status, 400, "customer credentials without their bound shopper proof are rejected");
  checkoutRateLimited = false;

  const invalidJson = await fetch(`${base}/checkouts`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "malformed-json" },
    body: "{",
  });
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidJson.headers.get("cache-control"), "no-store");
  assert.equal(invalidJson.headers.get("referrer-policy"), "no-referrer");

  const privateToken = "sensitive-bearer-token-should-never-be-logged-0000000000000000";
  const privateRead = await fetch(`${base}/guest/orders/AUR-350E8400E29B41D4A716446655440001`, {
    headers: { authorization: `Bearer ${privateToken}` },
  });
  assert.equal(privateRead.status, 404);
  assert.equal(privateRead.headers.get("cache-control"), "no-store");
  assert.equal(privateRead.headers.get("referrer-policy"), "no-referrer");
  assert.equal(calls.guestOrder, 1);
  const joinedLogs = capturedLogs.join("");
  for (const privateValue of [privateToken, "opaque-token-that-is-only-returned-on-initial-create-000000", "Sample Guest", "guest@example.invalid", "+2348000000000"]) {
    assert.equal(joinedLogs.includes(privateValue), false, `request logs must omit ${privateValue}`);
  }
  } finally {
    process.stdout.write = originalWrite;
  }
});
