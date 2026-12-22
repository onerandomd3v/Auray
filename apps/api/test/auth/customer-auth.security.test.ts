import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { ArgumentsHost } from "@nestjs/common";
import { ApiExceptionFilter } from "../../src/http/api-exception.filter.js";
import { createOtpMac, decryptDeliveryMaterial, encryptDeliveryMaterial, parseCustomerBffKeyring, parseCustomerKeyring } from "../../src/customer-auth/customer-auth-crypto.js";
import { canonicalCustomerEmail, customerDeliveryEstimate, customerRefundProjection, CUSTOMER_CHALLENGE_ID_PATTERN, CustomerAuthRateLimitError, CustomerAuthService, CustomerAuthSessionError, readCustomerOrderCursor, signCustomerOrderCursor } from "../../src/customer-auth/customer-auth.service.js";
import { validateEnvironment } from "../../src/runtime-config.js";
import { createApiApplication } from "../../src/main.js";
import { AppModule } from "../../src/app.module.js";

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

test("delivery estimates normalize recognized aliases and use support fallback for unknown destinations", () => {
  assert.equal(customerDeliveryEstimate("NG", "Lagos State", "paid"), "Lagos: 4–5 working days");
  assert.equal(customerDeliveryEstimate("NG", "State of Lagos", "paid"), "Lagos: 4–5 working days");
  assert.equal(customerDeliveryEstimate("NG", "Akwa-Ibom State", "paid"), "elsewhere in Nigeria: 5–7 working days");
  assert.equal(customerDeliveryEstimate("NG", "Somewhere", "paid"), "Delivery timing will be confirmed by support.");
  assert.equal(customerDeliveryEstimate("ZZ", "Lagos", "paid"), "Delivery timing will be confirmed by support.");
  assert.equal(customerDeliveryEstimate("US", "Any", "paid"), "international: 7–10 working days");
  assert.equal(customerDeliveryEstimate("IS", "Capital Region", "paid"), "international: 7–10 working days");
  assert.equal(customerDeliveryEstimate("NG", "NG-LA", "paid"), "Lagos: 4–5 working days");
  assert.equal(customerDeliveryEstimate("NG", "NG-FC", "paid"), "elsewhere in Nigeria: 5–7 working days");
  assert.equal(customerDeliveryEstimate("NG", "Lagos", "pending"), null);
});

test("customer challenge identifiers must have canonical UUID structure", () => {
  assert.equal(CUSTOMER_CHALLENGE_ID_PATTERN.test(id), true);
  assert.equal(CUSTOMER_CHALLENGE_ID_PATTERN.test("------------------------------------"), false);
  assert.equal(CUSTOMER_CHALLENGE_ID_PATTERN.test("41da06c4-b89b-4088-841e-9fb168dca99"), false);
});

test("customer order cursors are signed, identity-bound, and retain timestamp precision", () => {
  const env = { CUSTOMER_ORDER_CURSOR_HMAC_KEY: randomBytes(32).toString("base64url") } as NodeJS.ProcessEnv;
  const payload = { v: 1 as const, identityId: id, createdAt: "2026-12-19T10:11:12.123456Z", orderId: "ac8804e6-58ab-4f57-a618-9bf1eab4a9af" };
  const cursor = signCustomerOrderCursor(payload, env);
  assert.deepEqual(readCustomerOrderCursor(cursor, id, env), payload);
  assert.throws(() => readCustomerOrderCursor(cursor, "other-identity", env));
  assert.throws(() => readCustomerOrderCursor(`${cursor}x`, id, env));
  assert.throws(() => readCustomerOrderCursor("x".repeat(1025), id, env));

  const key = Buffer.from(env.CUSTOMER_ORDER_CURSOR_HMAC_KEY!, "base64url");
  const signedPayload = (overrides: Record<string, unknown>) => {
    const encoded = Buffer.from(JSON.stringify({ ...payload, ...overrides })).toString("base64url");
    const signature = createHmac("sha256", key).update(encoded).digest("base64url");
    return `${encoded}.${signature}`;
  };
  for (const invalid of [
    signedPayload({ createdAt: "2026-02-30T10:11:12.123456Z" }),
    signedPayload({ createdAt: "0000-01-01T00:00:00.000000Z" }),
    signedPayload({ createdAt: "2026-12-19T24:11:12.123456Z" }),
    signedPayload({ orderId: "ac8804e6-58ab-4f57-a618-9bf1eab4a9a" }),
    signedPayload({ orderId: "ac8804e6-58ab-4f57-a618-9bf1eab4a9af-" }),
  ]) assert.throws(() => readCustomerOrderCursor(invalid, id, env), CustomerAuthSessionError);

  const validEncoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const validSignature = createHmac("sha256", key).update(validEncoded).digest("base64url");
  assert.throws(() => readCustomerOrderCursor(`${validEncoded}.${validSignature}=`, id, env), CustomerAuthSessionError);
  assert.throws(() => readCustomerOrderCursor(`${validEncoded}=${validSignature}`, id, env), CustomerAuthSessionError);
});

test("customer authentication throttles include their computed Retry-After value", () => {
  const headers = new Map<string, string>();
  const response = {
    setHeader: (name: string, value: string) => headers.set(name, value),
    type: () => response,
    status: () => response,
    json: () => undefined,
  };
  const request = { headers: {}, originalUrl: "/v1/customer/auth/challenges" };
  const host = { switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }) } as unknown as ArgumentsHost;
  new ApiExceptionFilter().catch(new CustomerAuthRateLimitError(600), host);
  assert.equal(headers.get("Retry-After"), "600");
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
  assert.deepEqual(await service.cleanupExpiredMetadata(), { ciphertextsErased: 0, deliveryEventsDeleted: 0, outboxRowsDeleted: 0, challengesDeleted: 0, sessionsDeleted: 0, identitiesDeleted: 0, rateBucketsDeleted: 0, retentionLagSeconds: 0 });
  assert.throws(() => validateEnvironment({ CUSTOMER_AUTH_ENABLED: "enabled" }), /CUSTOMER_AUTH_ENABLED/);
});

test("customer refund projection exposes only confirmed card amounts and keeps pending, ambiguous, failed and manual cases distinct", () => {
  assert.equal(customerRefundProjection(true, "10000", "0", null, null).status, "not_refunded");
  assert.equal(customerRefundProjection(true, "10000", "0", "pending", "5000").status, "pending");
  assert.equal(customerRefundProjection(true, "10000", "2500", "pending", "5000").status, "partially_refunded");
  assert.equal(customerRefundProjection(true, "10000", "0", "ambiguous", "5000").status, "confirming");
  assert.equal(customerRefundProjection(true, "10000", "0", "failed", "5000").status, "not_completed");
  assert.equal(customerRefundProjection(true, "10000", "2500", "succeeded", "10000").status, "partially_refunded");
  assert.equal(customerRefundProjection(true, "10000", "10000", "succeeded", null).status, "refunded");
  assert.equal(customerRefundProjection(true, "10000", "0", "succeeded", null).status, "confirming");
  assert.equal(customerRefundProjection(false, "10000", "10000", "succeeded", null).status, "manual_support");
  assert.deepEqual(customerRefundProjection(true, "10000", "2500", "succeeded", null), {
    status: "partially_refunded", amountConfirmedKobo: "2500", estimatedArrival: "5–7 working days", request: null,
  });
  assert.deepEqual(customerRefundProjection(true, "10000", "2500", "pending", "5000").request, { status: "pending", amountRequestedKobo: "5000" });
  assert.deepEqual(customerRefundProjection(true, "10000", "10000", "ambiguous", "1000"), {
    status: "confirming", amountConfirmedKobo: "10000", estimatedArrival: "5–7 working days", request: { status: "confirming", amountRequestedKobo: null },
  });
  assert.deepEqual(customerRefundProjection(true, "10000", "10000", "ambiguous", "1000").request, { status: "confirming", amountRequestedKobo: null });
  assert.equal(customerRefundProjection(true, "10000", "10001", null, null).status, "confirming");
  assert.equal(customerRefundProjection(true, "bad", "20", null, null).amountConfirmedKobo, "0");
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
  const orderAccess = { ...env, CUSTOMER_ORDER_ACCESS_ENABLED: "true", CUSTOMER_ORDER_CURSOR_HMAC_KEY: makeKey() } as NodeJS.ProcessEnv;
  assert.deepEqual(validateEnvironment(orderAccess), { port: 4000, mcpEnabled: false });
  assert.throws(() => validateEnvironment({ ...orderAccess, CUSTOMER_ORDER_CURSOR_HMAC_KEY: keys.otp }), /separate 32-byte cursor key/);
  assert.throws(() => validateEnvironment({ ...env, CUSTOMER_ORDER_ACCESS_ENABLED: "enabled" }), /CUSTOMER_ORDER_ACCESS_ENABLED/);
  assert.throws(() => validateEnvironment({ ...env, CUSTOMER_ORDER_ACCESS_ENABLED: "true" }), /separate 32-byte cursor key/);
});

test("customer auth API remains gated and sensitive headers cover guard and parser errors", async (context) => {
  const previous = process.env.CUSTOMER_AUTH_ENABLED;
  const previousBffKeys = process.env.CUSTOMER_AUTH_BFF_KEYS;
  process.env.CUSTOMER_AUTH_ENABLED = "false";
  const app = await createApiApplication(AppModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => {
    await app.close();
    if (previous === undefined) delete process.env.CUSTOMER_AUTH_ENABLED;
    else process.env.CUSTOMER_AUTH_ENABLED = previous;
    if (previousBffKeys === undefined) delete process.env.CUSTOMER_AUTH_BFF_KEYS;
    else process.env.CUSTOMER_AUTH_BFF_KEYS = previousBffKeys;
  });
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}/v1/customer/auth/challenges`;
  const disabled = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  assert.equal(disabled.status, 503);
  assert.equal(disabled.headers.get("cache-control"), "no-store");
  assert.equal(disabled.headers.get("referrer-policy"), "no-referrer");
  assert.equal(disabled.headers.get("x-robots-tag"), "noindex, nofollow, noarchive");
  const disabledOrders = await fetch(`http://127.0.0.1:${address.port}/v1/customer/orders`);
  assert.equal(disabledOrders.status, 503, "customer order reads remain gated by default");
  assert.equal(disabledOrders.headers.get("cache-control"), "no-store");
  const malformed = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.headers.get("cache-control"), "no-store");
  assert.equal(malformed.headers.get("pragma"), "no-cache");
  const mixedCase = await fetch(`http://127.0.0.1:${address.port}/v1/Customer/auth/challenges`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  assert.equal(mixedCase.status, 503);
  assert.equal(mixedCase.headers.get("cache-control"), "no-store");
  assert.equal(mixedCase.headers.get("referrer-policy"), "no-referrer");

  process.env.CUSTOMER_AUTH_ENABLED = "true";
  process.env.CUSTOMER_AUTH_BFF_KEYS = JSON.stringify({ customer: randomBytes(32).toString("base64url") });
  const adminCredential = await fetch(base, { method: "POST", headers: { "content-type": "application/json", "x-admin-bff-key": randomBytes(32).toString("base64url"), cookie: "__Host-admin-session=opaque" }, body: JSON.stringify({ email }) });
  assert.equal(adminCredential.status, 401, "Admin credentials do not authenticate to customer routes");
  const mcpCredential = await fetch(base, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${randomBytes(32).toString("base64url")}` }, body: JSON.stringify({ email }) });
  assert.equal(mcpCredential.status, 401, "MCP bearer credentials do not authenticate to customer routes");
  const adminClaim = await fetch(`http://127.0.0.1:${address.port}/v1/customer/orders/AUR-TEST-1/claim`, { method: "POST", headers: { "x-admin-bff-key": randomBytes(32).toString("base64url"), cookie: "__Host-admin-session=opaque" } });
  assert.equal(adminClaim.status, 401, "Admin credentials do not authenticate customer claims");
  const mcpOrders = await fetch(`http://127.0.0.1:${address.port}/v1/customer/orders`, { headers: { authorization: `Bearer ${randomBytes(32).toString("base64url")}` } });
  assert.equal(mcpOrders.status, 401, "MCP credentials do not authenticate customer order reads");
});
