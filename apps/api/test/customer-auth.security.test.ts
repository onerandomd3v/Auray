import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createOtpMac, decryptDeliveryMaterial, encryptDeliveryMaterial, parseCustomerBffKeyring, parseCustomerKeyring } from "../src/customer-auth/customer-auth-crypto.js";
import { canonicalCustomerEmail, CustomerAuthService } from "../src/customer-auth/customer-auth.service.js";
import { validateEnvironment } from "../src/runtime-config.js";
import { createApiApplication } from "../src/main.js";
import { AppModule } from "../src/app.module.js";

const key = randomBytes(32);
const id = "41da06c4-b89b-4088-841e-9fb168dca988";
const flow = "ab".repeat(32);
const email = "buyer@example.com";

test("customer OTP delivery ciphertext is bound to challenge, flow and normalized address", () => {
  const encrypted = encryptDeliveryMaterial(key, id, flow, email, "004201");
  assert.equal(decryptDeliveryMaterial(key, id, flow, email, encrypted), "004201");
  assert.equal(decryptDeliveryMaterial(key, id, "cd".repeat(32), email, encrypted), undefined);
  assert.equal(decryptDeliveryMaterial(key, id, flow, "other@example.com", encrypted), undefined);
  assert.equal(decryptDeliveryMaterial(key, "9ac051c5-e819-4566-bbb5-6076d4b9f2dc", flow, email, encrypted), undefined);
});

test("customer email canonicalization preserves local-part case and normalizes the domain", () => {
  assert.equal(canonicalCustomerEmail("  Buyer.Name@EXAMPLE.COM  "), "Buyer.Name@example.com");
  assert.equal(canonicalCustomerEmail("ｂｕｙｅｒ＠ＥＸＡＭＰＬＥ．ＣＯＭ"), "buyer@example.com");
});

test("customer OTP MAC binds the challenge context and keyrings accept at most active and previous keys", () => {
  const mac = createOtpMac(key, id, flow, email, "004201");
  assert.notEqual(mac, createOtpMac(key, id, flow, email, "004202"));
  assert.notEqual(mac, createOtpMac(key, id, "cd".repeat(32), email, "004201"));
  const encoded = JSON.stringify({ current: key.toString("base64url"), previous: randomBytes(32).toString("base64url") });
  assert.equal(parseCustomerKeyring(encoded, "current")?.keys.size, 2);
  assert.equal(parseCustomerKeyring(JSON.stringify({ current: key.toString("base64url"), previous: key.toString("base64url"), next: key.toString("base64url") }), "current"), undefined);
  assert.equal(parseCustomerBffKeyring(encoded).size, 2);
});

test("customer auth is default-off and disabled API requests fail before database access", async () => {
  assert.deepEqual(validateEnvironment({}), { port: 4000, mcpEnabled: false });
  const service = new CustomerAuthService(undefined, { CUSTOMER_AUTH_ENABLED: "false" });
  await assert.rejects(service.requestCode(email, "ab".repeat(32), { headers: {} }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 503);
  assert.deepEqual(await service.cleanupExpiredMetadata(), { ciphertextsErased: 0, deliveryEventsDeleted: 0, outboxRowsDeleted: 0, challengesDeleted: 0, sessionsDeleted: 0, identitiesDeleted: 0, rateBucketsDeleted: 0 });
  assert.throws(() => validateEnvironment({ CUSTOMER_AUTH_ENABLED: "enabled" }), /CUSTOMER_AUTH_ENABLED/);
});

test("enabled customer auth requires distinct bounded secrets, a sender and a capped provider quota", () => {
  const makeKey = () => randomBytes(32).toString("base64url");
  const keys = {
    otp: makeKey(), delivery: makeKey(), rate: makeKey(), bff: makeKey(), ip: makeKey(),
  };
  const env = {
    CUSTOMER_AUTH_ENABLED: "true",
    AURAY_STOREFRONT_ORIGIN: "https://shop.example.test",
    CUSTOMER_OTP_HMAC_KEYS: JSON.stringify({ current: keys.otp }), CUSTOMER_OTP_HMAC_ACTIVE_KEY_ID: "current",
    CUSTOMER_DELIVERY_ENCRYPTION_KEYS: JSON.stringify({ current: keys.delivery }), CUSTOMER_DELIVERY_ENCRYPTION_ACTIVE_KEY_ID: "current",
    CUSTOMER_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ current: keys.rate }), CUSTOMER_RATE_LIMIT_HMAC_ACTIVE_KEY_ID: "current",
    CUSTOMER_AUTH_BFF_KEYS: JSON.stringify({ current: keys.bff }), CUSTOMER_CLIENT_IP_HMAC_KEY: keys.ip,
    CUSTOMER_OTP_SEND_LIMIT_15M: "80", CUSTOMER_OTP_SEND_LIMIT_1D: "800",
    SENDBYTE_API_KEY: "configured", SENDBYTE_FROM: "Auray <orders@example.test>",
  } as NodeJS.ProcessEnv;
  assert.deepEqual(validateEnvironment(env), { port: 4000, mcpEnabled: false });
  assert.throws(() => validateEnvironment({ ...env, CUSTOMER_DELIVERY_ENCRYPTION_KEYS: JSON.stringify({ current: keys.otp }) }), /Customer authentication requires/);
  assert.throws(() => validateEnvironment({ ...env, CUSTOMER_OTP_SEND_LIMIT_15M: "101" }), /Customer authentication requires/);
  assert.throws(() => validateEnvironment({ ...env, SENDBYTE_API_KEY: undefined }), /Customer authentication requires/);
});

test("customer auth API remains gated and sensitive headers cover guard and parser errors", async (context) => {
  const previous = process.env.CUSTOMER_AUTH_ENABLED;
  process.env.CUSTOMER_AUTH_ENABLED = "false";
  const app = await createApiApplication(AppModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => {
    await app.close();
    if (previous === undefined) delete process.env.CUSTOMER_AUTH_ENABLED;
    else process.env.CUSTOMER_AUTH_ENABLED = previous;
  });
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}/v1/customer/auth/challenges`;
  const disabled = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  assert.equal(disabled.status, 503);
  assert.equal(disabled.headers.get("cache-control"), "no-store");
  assert.equal(disabled.headers.get("referrer-policy"), "no-referrer");
  assert.equal(disabled.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  const malformed = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.headers.get("cache-control"), "no-store");
  assert.equal(malformed.headers.get("pragma"), "no-cache");
  const mixedCase = await fetch(`http://127.0.0.1:${address.port}/v1/Customer/auth/challenges`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  assert.equal(mixedCase.status, 503);
  assert.equal(mixedCase.headers.get("cache-control"), "no-store");
  assert.equal(mixedCase.headers.get("referrer-policy"), "no-referrer");
});
