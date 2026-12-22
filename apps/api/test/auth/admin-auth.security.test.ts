import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { Controller, Get, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AppModule } from "../../src/app.module.js";
import { createApiApplication } from "../../src/main.js";
import {
  hashPassword,
  verifyPassword,
  matchingTotpStep,
  parseBffKeyring,
  parseTotpEncryptionKeyring,
  verifyBffHeaders,
  requireTrustedClientId,
  assertAdminOrigin,
} from "../../src/admin-auth/admin-auth.service.js";
import { validateEnvironment } from "../../src/runtime-config.js";
import { adminRoutePolicy, AdminNamespaceGuard } from "../../src/admin-auth/admin-namespace.guard.js";
import { AdminAuthModule } from "../../src/admin-auth/admin-auth.module.js";

class FutureAdminController {
  report() { return { protected: true }; }
}
Get("report")(FutureAdminController.prototype, "report", Object.getOwnPropertyDescriptor(FutureAdminController.prototype, "report")!);
Controller("admin/future")(FutureAdminController);

@Module({
  imports: [AdminAuthModule],
  controllers: [FutureAdminController],
  providers: [{ provide: APP_GUARD, useClass: AdminNamespaceGuard }],
})
class FutureAdminGuardModule {}

test("admin passwords use Argon2id and reject invalid or mismatched hashes", async () => {
  const encoded = await hashPassword("a sufficiently long password");
  assert.match(encoded, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(
    await verifyPassword("a sufficiently long password", encoded),
    true,
  );
  assert.equal(
    await verifyPassword("a different long password", encoded),
    false,
  );
  assert.equal(await verifyPassword("password", "legacy-password-hash"), false);
});

test("TOTP accepts the RFC 6238 six-digit SHA-1 vector within one time step", () => {
  const base32Secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // UTF-8: 12345678901234567890
  assert.equal(matchingTotpStep(base32Secret, "287082", 59_000), 1);
  assert.equal(matchingTotpStep(base32Secret, "000000", 59_000), undefined);
  assert.equal(
    matchingTotpStep(base32Secret, "287082", 59_000 + 600_000),
    undefined,
  );
});

test("BFF key verification requires one exact configured 32-byte key", () => {
  const key = randomBytes(32).toString("base64url");
  const previous = randomBytes(32).toString("base64url");
  const env = {
    ADMIN_BFF_KEYS: JSON.stringify({ current: key, previous }),
    NODE_ENV: "test",
  } as NodeJS.ProcessEnv;
  const headers = { "x-auray-bff-key-id": "current", "x-auray-bff-key": key };
  assert.equal(parseBffKeyring(env.ADMIN_BFF_KEYS).size, 2);
  assert.equal(verifyBffHeaders({ headers, method: "GET" }, env), true);
  assert.equal(
    verifyBffHeaders(
      { headers: { ...headers, "x-auray-bff-key": previous }, method: "GET" },
      env,
    ),
    false,
  );
  assert.equal(
    verifyBffHeaders(
      {
        headers: { ...headers, "x-auray-bff-key": `${key},${key}` },
        method: "GET",
      },
      env,
    ),
    false,
  );
  assert.equal(
    verifyBffHeaders(
      { headers: { "x-auray-bff-key": key }, method: "GET" },
      env,
    ),
    false,
  );
  assert.equal(
    parseBffKeyring(JSON.stringify({ a: key, b: previous, c: key })).size,
    0,
  );
  assert.equal(
    parseBffKeyring(JSON.stringify({ "2": key, "1": previous })).size,
    0,
    "integer-like key IDs cannot reorder the current key in JSON",
  );
});

test("TOTP encryption keyring requires an explicit configured active ID", () => {
  const current = randomBytes(32).toString("base64url");
  const previous = randomBytes(32).toString("base64url");
  const keyring = parseTotpEncryptionKeyring(
    JSON.stringify({ current, previous }),
    "current",
  );
  assert.ok(keyring);
  assert.equal(keyring.activeKeyId, "current");
  assert.equal(keyring.keys.size, 2);
  assert.equal(parseTotpEncryptionKeyring(JSON.stringify({ current }), "missing"), undefined);
  assert.equal(parseTotpEncryptionKeyring(JSON.stringify({ "2": current, "1": previous }), "2"), undefined);
});

test("trusted client identity exists only on an authenticated BFF request", () => {
  const key = randomBytes(32).toString("base64url");
  const clientId = randomBytes(32).toString("base64url");
  const env = { ADMIN_BFF_KEYS: JSON.stringify({ current: key }) } as NodeJS.ProcessEnv;
  assert.throws(() => requireTrustedClientId({ method: "POST", headers: { "x-auray-client-id": clientId } }, env));
  assert.throws(() => requireTrustedClientId({ method: "POST", headers: {
    "x-auray-bff-key-id": "current", "x-auray-bff-key": key,
  } }, env), /Service Unavailable/);
  assert.equal(requireTrustedClientId({ method: "POST", headers: {
    "x-auray-bff-key-id": "current", "x-auray-bff-key": key, "x-auray-client-id": clientId,
    "x-forwarded-for": "192.0.2.1",
  } }, env), clientId);
  assert.throws(() => requireTrustedClientId({ method: "POST", headers: {
    "x-auray-bff-key-id": "current", "x-auray-bff-key": key, "x-auray-client-id": "attacker-chosen",
  } }, env));
});

test("admin route policy defaults every admin controller path to owner authorization", () => {
  assert.equal(adminRoutePolicy("admin/future", "report", "GET"), "owner");
  assert.equal(adminRoutePolicy("Admin/Future", "report", "GET"), "owner", "case variants remain protected");
  assert.equal(adminRoutePolicy("admin/auth", "login", "POST"), "restricted_auth");
  assert.equal(adminRoutePolicy("admin/auth", "password/forgot", "POST"), "restricted_auth");
  assert.equal(adminRoutePolicy("admin/auth", "password/reset", "POST"), "restricted_auth");
  assert.equal(adminRoutePolicy("admin/auth", "email/verify", "POST"), "restricted_auth");
  assert.equal(adminRoutePolicy("admin/auth", "password/change", "POST"), "owner");
  assert.equal(adminRoutePolicy("admin/auth", "email/change", "POST"), "owner");
  assert.equal(adminRoutePolicy("admin/auth", "mfa/recovery-enrollment", "POST"), "restricted_auth");
  assert.equal(adminRoutePolicy("admin/auth", "mfa/recovery-enrollment", "GET"), "owner",
    "a GET alias cannot expose a recovery seed without owner authorization");
  assert.equal(adminRoutePolicy("admin/auth", "session", "GET"), "owner");
  assert.equal(adminRoutePolicy("admin/auth", "unknown", "POST"), "owner");
  assert.equal(adminRoutePolicy(["public", "admin/future"], "report", "GET"), "owner",
    "any admin alias makes the shared handler require owner authorization");
  assert.equal(adminRoutePolicy("catalog", "products", "GET"), "outside_admin");
  assert.equal(adminRoutePolicy("admin", "auth/login", "POST"), "restricted_auth",
    "global URL prefixes are stripped by Nest before controller metadata is classified");
  assert.equal(adminRoutePolicy("v1/admin/auth", "login", "POST"), "restricted_auth",
    "a version prefix in route metadata does not bypass the restricted-auth allowlist");
});

test("admin origin must match exactly for a state-changing request", () => {
  const env = {
    ADMIN_AUTH_ORIGIN: "https://admin.example.invalid",
    NODE_ENV: "production",
  } as NodeJS.ProcessEnv;
  assert.doesNotThrow(() =>
    assertAdminOrigin(
      { method: "POST", headers: { origin: env.ADMIN_AUTH_ORIGIN } },
      env,
    ),
  );
  assert.throws(() =>
    assertAdminOrigin(
      {
        method: "POST",
        headers: { origin: "https://attacker.example.invalid" },
      },
      env,
    ),
  );
  assert.throws(() =>
    assertAdminOrigin(
      { method: "POST", headers: { origin: "https://admin.example.invalid/" } },
      env,
    ),
  );
  assert.throws(() => assertAdminOrigin({ method: "POST", headers: {} }, env));
});

test("production startup requires bounded BFF and TOTP encryption keyrings plus exact HTTPS admin origin", () => {
  const key = randomBytes(32).toString("base64url");
  const keys = JSON.stringify({ current: key });
  const checkoutIpKeys = JSON.stringify({ current: randomBytes(32).toString("base64url") });
  assert.throws(
    () =>
      validateEnvironment({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://a:b@localhost/auray",
      } as NodeJS.ProcessEnv),
    /ADMIN_BFF_KEYS/,
  );
  assert.deepEqual(
    validateEnvironment({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://a:b@localhost/auray",
      ADMIN_BFF_KEYS: keys,
      ADMIN_AUTH_ENCRYPTION_KEYS: keys,
      ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: "current",
      ADMIN_AUTH_ORIGIN: "https://admin.example.invalid",
      CHECKOUT_CLIENT_IP_HMAC_KEYS: checkoutIpKeys,
      CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "current",
    } as NodeJS.ProcessEnv),
    { port: 4000, databaseUrl: "postgresql://a:b@localhost/auray", mcpEnabled: false },
  );
  assert.throws(
    () => validateEnvironment({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://a:b@localhost/auray",
      ADMIN_BFF_KEYS: keys,
      ADMIN_AUTH_ENCRYPTION_KEYS: keys,
      CHECKOUT_CLIENT_IP_HMAC_KEYS: checkoutIpKeys,
      CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "current",
      ADMIN_AUTH_ORIGIN: "https://admin.example.invalid",
    } as NodeJS.ProcessEnv),
    /ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID/,
    "production startup requires the explicit active TOTP encryption key ID",
  );
  assert.throws(
    () =>
      validateEnvironment({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://a:b@localhost/auray",
        ADMIN_BFF_KEYS: keys,
        ADMIN_AUTH_ENCRYPTION_KEYS: keys,
        ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: "current",
        ADMIN_AUTH_ORIGIN: "http://admin.example.invalid",
        CHECKOUT_CLIENT_IP_HMAC_KEYS: checkoutIpKeys,
        CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "current",
      } as NodeJS.ProcessEnv),
    /ADMIN_AUTH_ORIGIN/,
  );
});

test("admin authentication routes require the BFF key and a session; auth responses are never cacheable", async (context) => {
  const oldKeys = process.env.ADMIN_BFF_KEYS;
  const oldOrigin = process.env.ADMIN_AUTH_ORIGIN;
  delete process.env.ADMIN_BFF_KEYS;
  process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.invalid";
  const app = await createApiApplication(AppModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => {
    await app.close();
    if (oldKeys === undefined) delete process.env.ADMIN_BFF_KEYS;
    else process.env.ADMIN_BFF_KEYS = oldKeys;
    if (oldOrigin === undefined) delete process.env.ADMIN_AUTH_ORIGIN;
    else process.env.ADMIN_AUTH_ORIGIN = oldOrigin;
  });
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const unauthenticated = await fetch(`${base}/v1/admin/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "owner@example.invalid",
      password: "never-log-this-password",
    }),
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers.get("cache-control"), "no-store");
  assert.equal(unauthenticated.headers.get("referrer-policy"), "no-referrer");
  const error = await unauthenticated.text();
  assert.doesNotMatch(error, /never-log-this-password|owner@example/);

  const unauthenticatedRefund = await fetch(`${base}/v1/admin/refunds`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ paymentAttemptId: randomBytes(16).toString("hex"), amountKobo: "10000", idempotencyKey: "refund-security-test-0001", confirmed: true }),
  });
  assert.equal(unauthenticatedRefund.status, 401, "refund initiation is protected by the global owner-only admin guard");
  assert.equal(unauthenticatedRefund.headers.get("cache-control"), "no-store");

  const unauthenticatedFulfilment = await fetch(`${base}/v1/admin/orders/AUR-SECURITY/fulfilment`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "processing" }) });
  assert.equal(unauthenticatedFulfilment.status, 401, "fulfilment mutations require an authenticated owner session");
  const unauthenticatedQuote = await fetch(`${base}/v1/admin/orders/AUR-SECURITY/delivery-quotes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amountKobo: 100 }) });
  assert.equal(unauthenticatedQuote.status, 401, "delivery quotes require an authenticated owner session");
  const unauthenticatedDeliveryEvent = await fetch(`${base}/v1/admin/orders/AUR-SECURITY/delivery-payment-events`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "paid" }) });
  assert.equal(unauthenticatedDeliveryEvent.status, 401, "manual delivery observations require an authenticated owner session");

  process.env.ADMIN_BFF_KEYS = JSON.stringify({ current: randomBytes(32).toString("base64url") });
  const ownerWriteHeaders = {
    "content-type": "application/json",
    "x-auray-bff-key-id": "current",
    "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
    authorization: `Bearer ${randomBytes(32).toString("base64url")}`,
  };
  const missingOriginFulfilment = await fetch(`${base}/v1/admin/orders/AUR-SECURITY/fulfilment`, { method: "PATCH", headers: ownerWriteHeaders, body: JSON.stringify({ status: "processing" }) });
  assert.equal(missingOriginFulfilment.status, 403, "fulfilment writes require the configured admin Origin");
  const missingCsrfFulfilment = await fetch(`${base}/v1/admin/orders/AUR-SECURITY/fulfilment`, { method: "PATCH", headers: { ...ownerWriteHeaders, origin: "https://admin.example.invalid" }, body: JSON.stringify({ status: "processing" }) });
  assert.equal(missingCsrfFulfilment.status, 403, "fulfilment writes require a session-bound CSRF token");
  const unauthenticatedRefundRead = await fetch(`${base}/v1/admin/refunds/${randomUUID()}`, {
    headers: {
      "x-auray-bff-key-id": "current",
      "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
    },
  });
  assert.equal(unauthenticatedRefundRead.status, 401, "valid BFF transport credentials do not bypass the global owner guard for refund reads");

  const unauthenticatedRefundReview = await fetch(`${base}/v1/admin/refunds/review`, {
    headers: {
      "x-auray-bff-key-id": "current",
      "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
    },
  });
  assert.equal(unauthenticatedRefundReview.status, 401, "refund eligibility and event history are owner-only even with valid BFF transport credentials");
  const unauthenticatedRefundAudit = await fetch(`${base}/v1/admin/refunds/review/${randomUUID()}/history`, {
    headers: {
      "x-auray-bff-key-id": "current",
      "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
    },
  });
  assert.equal(unauthenticatedRefundAudit.status, 401, "payment-scoped audit history remains owner-only even with valid BFF transport credentials");

  const validKeyButNoSession = await fetch(`${base}/v1/admin/auth/session`, {
    headers: {
      "x-auray-bff-key-id": "current",
      "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
    },
  });
  assert.equal(
    validKeyButNoSession.status,
    401,
    `the transport key does not grant owner authorization: ${await validKeyButNoSession.text()}`,
  );
  assert.equal(validKeyButNoSession.headers.get("cache-control"), "no-store");
  const nullRecoveryPassword = await fetch(`${base}/v1/admin/auth/mfa/recovery-enrollment/confirm`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://admin.example.invalid",
      "x-auray-bff-key-id": "current",
      "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
      "x-auray-client-id": randomBytes(32).toString("base64url"),
    },
    body: JSON.stringify({ code: "123456", password: null }),
  });
  assert.equal(nullRecoveryPassword.status, 400,
    "a supplied null password must fail DTO validation before recovery service work");
  const publicSecurityHeaders = {
    "content-type": "application/json",
    origin: "https://admin.example.invalid",
    "x-auray-bff-key-id": "current",
    "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
    "x-auray-client-id": randomBytes(32).toString("base64url"),
  };
  const publicResetRequest = await fetch(`${base}/v1/admin/auth/password/forgot`, {
    method: "POST", headers: publicSecurityHeaders, body: JSON.stringify({ email: "owner@example.invalid" }),
  });
  assert.equal(publicResetRequest.status, 503,
    "stateless forgot-password requests pass the restricted route policy without a session or CSRF cookie, then fail closed when the database is unavailable");
  const wrongOriginResetRequest = await fetch(`${base}/v1/admin/auth/password/forgot`, {
    method: "POST", headers: { ...publicSecurityHeaders, origin: "https://attacker.example.invalid" }, body: JSON.stringify({ email: "owner@example.invalid" }),
  });
  assert.equal(wrongOriginResetRequest.status, 403, "public recovery still enforces the exact configured Origin");
  const publicResetProof = await fetch(`${base}/v1/admin/auth/password/reset`, {
    method: "POST", headers: publicSecurityHeaders,
    body: JSON.stringify({ token: randomBytes(32).toString("base64url"), proofType: "totp", proof: "123456", password: "new password phrase" }),
  });
  assert.equal(publicResetProof.status, 503, "valid reset DTO reaches the API without a session or CSRF cookie but cannot bypass database availability");
  const publicEmailVerify = await fetch(`${base}/v1/admin/auth/email/verify`, {
    method: "POST", headers: { ...publicSecurityHeaders, origin: "https://attacker.example.invalid" },
    body: JSON.stringify({ token: randomBytes(32).toString("base64url") }),
  });
  assert.equal(publicEmailVerify.status, 403, "email verification is stateless but retains exact-origin enforcement");
  const mixedCaseAdminPath = await fetch(`${base}/v1/ADMIN/auth/session`, {
    headers: {
      "x-auray-bff-key-id": "current",
      "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS).current,
    },
  });
  assert.equal(mixedCaseAdminPath.status, 401);
  assert.equal(mixedCaseAdminPath.headers.get("cache-control"), "no-store",
    "matched admin routes keep private cache headers even when the browser uses mixed casing");
  assert.equal(mixedCaseAdminPath.headers.get("referrer-policy"), "no-referrer");
  assert.equal(
    (await fetch(`${base}/health`)).status,
    200,
    "public health remains outside the BFF boundary",
  );
});

test("a future admin controller is protected even when it declares no local guard", async (context) => {
  const oldKeys = process.env.ADMIN_BFF_KEYS;
  process.env.ADMIN_BFF_KEYS = JSON.stringify({ current: randomBytes(32).toString("base64url") });
  const app = await createApiApplication(FutureAdminGuardModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => {
    await app.close();
    if (oldKeys === undefined) delete process.env.ADMIN_BFF_KEYS;
    else process.env.ADMIN_BFF_KEYS = oldKeys;
  });
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/admin/future/report`, {
    headers: {
      "x-auray-bff-key-id": "current",
      "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS!).current,
    },
  });
  assert.equal(response.status, 401, "BFF transport authentication alone cannot pass the global admin guard");
});

test("operator recovery refuses piped secrets before database access and other scripts fail closed", () => {
  const fakeDatabaseUrl = "postgresql://test:test@127.0.0.1:1/auray_test";
  const script = (name: string, env: NodeJS.ProcessEnv) => spawnSync(process.execPath, ["--import", "tsx", resolve(process.cwd(), "scripts", name)], {
    cwd: process.cwd(), env: { ...process.env, ...env }, encoding: "utf8", timeout: 10_000,
  });

  const bootstrap = script("setup/bootstrap-admin.ts", {
    DATABASE_URL: fakeDatabaseUrl, ADMIN_BOOTSTRAP_EMAIL: "not-an-email", ADMIN_BOOTSTRAP_PASSWORD: "a sufficiently long password",
  });
  assert.equal(bootstrap.status, 1);
  assert.match(bootstrap.stderr, /ADMIN_BOOTSTRAP_EMAIL must be a valid email address/);

  const keyring = JSON.stringify({ current: randomBytes(32).toString("base64url") });
  const operatorRecovery = script("maintenance/operator-admin-recovery.ts", {
    DATABASE_URL: fakeDatabaseUrl, ADMIN_OPERATOR_ID: "test-operator", ADMIN_OPERATOR_VERIFICATION_ID: "verification-record-123",
    ADMIN_AUTH_ENCRYPTION_KEYS: keyring,
    ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: "missing",
  });
  assert.equal(operatorRecovery.status, 1);
  assert.match(operatorRecovery.stderr, /interactive controlled terminal/);

  const rotation = script("maintenance/rotate-admin-auth-encryption.ts", {
    DATABASE_URL: fakeDatabaseUrl, ADMIN_AUTH_ENCRYPTION_KEYS: keyring,
    ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: "missing",
  });
  assert.equal(rotation.status, 1);
  assert.match(rotation.stderr, /valid ADMIN_AUTH_ENCRYPTION_KEYS keyring/);
  assert.doesNotMatch(`${bootstrap.stderr}${operatorRecovery.stderr}${rotation.stderr}`, /test:test|sufficiently long password/);
});
