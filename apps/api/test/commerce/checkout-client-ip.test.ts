import assert from "node:assert/strict";
import test from "node:test";
import { signCheckoutClientIp, verifyCheckoutClientIpProof } from "@auray/checkout-client-ip";

const current = Buffer.alloc(32, 1).toString("base64url");
const previous = Buffer.alloc(32, 2).toString("base64url");
const env = { CHECKOUT_CLIENT_IP_HMAC_KEYS: JSON.stringify({ current, previous }), CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "current" } as NodeJS.ProcessEnv;

test("checkout shopper address proofs are fresh, request-bound, credential-bound and rotation-aware", () => {
  const now = 1_800_000_000;
  const first = signCheckoutClientIp("203.0.113.4", "checkout-1", { session: "session", bffKey: current, bffKeyId: "bff-1" }, env, now)!;
  const headers = Object.fromEntries(Object.entries(first).map(([key, value]) => [key.toLocaleLowerCase(), value]));
  headers["x-customer-session"] = "session";
  headers["x-customer-bff-key"] = current;
  headers["x-customer-bff-key-id"] = "bff-1";
  headers["cf-connecting-ip"] = "192.0.2.8";
  assert.deepEqual(verifyCheckoutClientIpProof(headers, "checkout-1", env, now), { present: true, valid: true, clientAddress: "203.0.113.4" });
  assert.equal(verifyCheckoutClientIpProof(headers, "checkout-2", env, now).valid, false);
  assert.equal(verifyCheckoutClientIpProof({ ...headers, "x-customer-session": "other" }, "checkout-1", env, now).valid, false);
  assert.equal(verifyCheckoutClientIpProof(headers, "checkout-1", env, now + 61).valid, false);
  assert.equal(verifyCheckoutClientIpProof(headers, "checkout-1", env, now - 6).valid, false);
  assert.equal(verifyCheckoutClientIpProof({ "x-auray-checkout-client-ip": "203.0.113.4" }, "checkout-1", env, now).valid, false);
});

test("proof canonicalizes IPv4-mapped IPv6 and accepts the previous key during rotation", () => {
  const now = 1_800_000_000;
  const signed = signCheckoutClientIp("::ffff:203.0.113.9", "checkout-1", {}, env, now)!;
  assert.equal(signed["X-Auray-Checkout-Client-IP"], "203.0.113.9");
  const headers = Object.fromEntries(Object.entries(signed).map(([key, value]) => [key.toLocaleLowerCase(), value]));
  const previousEnv = { CHECKOUT_CLIENT_IP_HMAC_KEYS: JSON.stringify({ previous }), CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "previous" } as NodeJS.ProcessEnv;
  const rotated = signCheckoutClientIp("2001:db8::1", "checkout-2", {}, previousEnv, now)!;
  const rotatedHeaders = Object.fromEntries(Object.entries(rotated).map(([key, value]) => [key.toLocaleLowerCase(), value]));
  assert.deepEqual(verifyCheckoutClientIpProof(rotatedHeaders, "checkout-2", env, now), { present: true, valid: true, clientAddress: "2001:db8::1" });
  assert.equal(verifyCheckoutClientIpProof(headers, "checkout-1", env, now).valid, true);
});
