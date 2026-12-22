import assert from "node:assert/strict";
import test from "node:test";
import { createHmac, randomBytes } from "node:crypto";
import { adminCookieNames, callAdminApi, isAllowedAdminApiPath, readJsonObject } from "../../src/server/admin-bff";
import { changePasswordRoute, completePasswordResetRoute, loginRoute, logoutRoute, recoverMfaRoute, requestEmailChangeRoute, requestPasswordResetRoute, sessionRoute, verifyEmailChangeRoute, verifyMfaRoute } from "../../src/server/admin-auth-routes";
import { productMediaRoute, variantByIdRoute, variantsRoute } from "../../src/server/catalogue-routes";
import { apiCatalogueAdapter } from "../../src/catalogue/api-adapter";
import { CatalogueError, userMessage } from "../../src/catalogue/errors";
import { publishPolicyRoute } from "../../src/server/policy-routes";
import { businessSettingsRoute } from "../../src/server/business-settings-routes";
import { parseOwnerSessionPayload } from "../../src/server/admin-session-contract";
import { authorizeOwnerContent } from "../../src/server/owner-route-guard";
import "../support/interaction-test-setup";

const token = () => randomBytes(32).toString("base64url");
const key = token();
const proxyKey = token();
const dependencies = {
  env: {
    NODE_ENV: "production",
    ADMIN_API_ORIGIN: "https://api.example.test",
    ADMIN_PUBLIC_ORIGIN: "https://admin.example.test",
    ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true",
    ADMIN_BFF_KEY_ID: "current",
    ADMIN_BFF_KEY: key,
    ADMIN_CLIENT_ID_HMAC_KEY: token(),
    ADMIN_TRUSTED_PROXY_HMAC_KEY: proxyKey,
  } as NodeJS.ProcessEnv,
};

function request(path: string, body: unknown, cookies = "", csrf?: string, method = "POST") {
  const address = "203.0.113.12";
  const signature = createHmac("sha256", Buffer.from(proxyKey, "base64url")).update(`auray-admin-proxy-address-v1\0${address}`).digest("base64url");
  const headers = new Headers({ origin: dependencies.env.ADMIN_PUBLIC_ORIGIN!, "content-type": "application/json", "x-auray-client-address": address, "x-auray-client-address-signature": signature });
  if (cookies) headers.set("cookie", cookies);
  if (csrf) headers.set("x-csrf-token", csrf);
  return new Request(`https://admin.example.test${path}`, { method, headers, body: JSON.stringify(body) });
}

function response(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function createCookieJar() {
  let now = 0;
  const cookies = new Map<string, { value: string; expiresAt: number }>();
  return {
    advance(seconds: number) { now += seconds * 1_000; },
    apply(response: Response) {
      for (const setCookie of response.headers.getSetCookie()) {
        const [pair, ...attributes] = setCookie.split(";");
        const separator = pair!.indexOf("=");
        const name = pair!.slice(0, separator);
        const value = pair!.slice(separator + 1);
        const maxAge = Number(attributes.find((attribute) => /^\s*Max-Age=/i.test(attribute))?.split("=", 2)[1]);
        if (!Number.isFinite(maxAge) || maxAge <= 0) cookies.delete(name);
        else cookies.set(name, { value, expiresAt: now + maxAge * 1_000 });
      }
    },
    header() {
      return [...cookies.entries()]
        .filter(([, cookie]) => cookie.expiresAt > now)
        .map(([name, cookie]) => `${name}=${cookie.value}`)
        .join("; ");
    },
    has(name: string) {
      const cookie = cookies.get(name);
      return Boolean(cookie && cookie.expiresAt > now);
    },
    time() { return now; },
  };
}

test("admin BFF allows only the fixed auth, catalogue, orders, settings, and policy routes", async () => {
  assert.equal(isAllowedAdminApiPath("/v1/admin/auth/login"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/auth/password/forgot"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/auth/password/reset"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/auth/password/change"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/auth/email/change"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/auth/email/verify"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/catalog/products?limit=24&status=draft"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/catalog/products/00000000-0000-4000-8000-000000000001/media"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/catalog/media/00000000-0000-4000-8000-000000000002"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/policies/history?beforeVersion=8"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/catalog/products?url=https://attacker.test"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders?page=2&pageSize=10&q=ARY&orderStatus=confirmed&productPaymentStatus=paid"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders/fulfilment-queue?status=processing&page=2&pageSize=20"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders/fulfilment-queue?status=on_hold"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders?page=0"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders?customerPhone=%2B2348012345678"), false);
  assert.equal(isAllowedAdminApiPath("https://attacker.test/v1/admin/auth/session"), false);

  let calls = 0;
  const result = await callAdminApi(request("/api/admin/proxy", {}), "/v1/admin/orders", "GET", "session", undefined, { ...dependencies, fetcher: async () => { calls += 1; return response({ data: [] }); } });
  assert.ok(result instanceof Response);
  assert.equal(result.status, 401);
  assert.equal(calls, 0);
});

test("admin BFF treats unreadable successful responses as unavailable while preserving valid null", async () => {
  const req = request("/api/admin/proxy", {}, `${adminCookieNames.session}=${token()}`);
  const unavailable = await callAdminApi(req, "/v1/admin/orders", "GET", "session", undefined, {
    ...dependencies,
    fetcher: async () => new Response("incomplete response", { status: 200 }),
  });
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), {
    error: { code: "ADMIN_SERVICE_UNAVAILABLE", message: "The owner service is temporarily unavailable." },
  });

  const validNull = await callAdminApi(req, "/v1/admin/orders", "GET", "session", undefined, {
    ...dependencies,
    fetcher: async () => response(null, 200),
  });
  assert.deepEqual(validNull, { status: 200, payload: null });

  const failedUpstream = await callAdminApi(req, "/v1/admin/orders", "GET", "session", undefined, {
    ...dependencies,
    fetcher: async () => new Response("incomplete response", { status: 502 }),
  });
  assert.deepEqual(failedUpstream, {
    status: 502,
    payload: { error: { code: "OWNER_REQUEST_FAILED", message: "The owner service is temporarily unavailable." } },
  });
});

test("password recovery BFF keeps the forgot-password acknowledgement generic and stateless", async () => {
  let forwardedHeaders: Headers | undefined;
  const result = await requestPasswordResetRoute(request("/api/admin/auth/password/forgot", { email: "owner@example.test" }), {
    ...dependencies,
    fetcher: async (_url, init) => { forwardedHeaders = new Headers(init?.headers); return response({ accepted: true }, 202); },
  });
  assert.equal(result.status, 202);
  assert.deepEqual(await result.json(), { accepted: true });
  assert.equal(forwardedHeaders?.has("x-csrf-token"), false);
  assert.equal(forwardedHeaders?.has("x-auray-client-id"), true);
});

test("password reset and email verification BFF routes forward only challenge data without cookies", async () => {
  const bearer = token();
  for (const [handler, path, body] of [
    [completePasswordResetRoute, "/v1/admin/auth/password/reset", { token: bearer, proofType: "totp", proof: "123456", password: "new password phrase" }],
    [verifyEmailChangeRoute, "/v1/admin/auth/email/verify", { token: bearer }],
  ] as const) {
    let forwardedUrl = "";
    const result = await handler(request(`/api/admin/auth/${path.split("/").slice(-2).join("/")}`, body), {
      ...dependencies,
      fetcher: async (url) => { forwardedUrl = String(url); return response({ ok: true }); },
    });
    assert.equal(result.status, 200);
    assert.equal(forwardedUrl, `https://api.example.test${path}`);
    assert.equal(result.headers.get("set-cookie")?.includes(adminCookieNames.session), true, "email verification clears stale browser sessions");
  }
});

test("password change installs the rotated owner cookie pair and email change retains the current session", async () => {
  const csrf = token(); const session = token(); const rotatedSession = token(); const rotatedCsrf = token();
  const cookies = `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`;
  const changedPassword = await changePasswordRoute(request("/api/admin/auth/password/change", { currentPassword: "current password phrase", code: "123456", newPassword: "new password phrase" }, cookies, csrf), {
    ...dependencies,
    fetcher: async () => response({ sessionToken: rotatedSession, csrfToken: rotatedCsrf, idleTimeoutSeconds: 43_200 }, 201),
  });
  assert.equal(changedPassword.status, 200);
  assert.match(changedPassword.headers.get("set-cookie") ?? "", new RegExp(`${adminCookieNames.session}=${rotatedSession}`));
  assert.match(changedPassword.headers.get("set-cookie") ?? "", new RegExp(`${adminCookieNames.csrf}=${rotatedCsrf}`));
  assert.doesNotMatch(await changedPassword.text(), new RegExp(`${rotatedSession}|${rotatedCsrf}`), "rotated tokens stay inside cookies");

  const emailChange = await requestEmailChangeRoute(request("/api/admin/auth/email/change", { email: "new-owner@example.test", currentPassword: "current password phrase", code: "654321" }, cookies, csrf), {
    ...dependencies,
    fetcher: async () => response({ requested: true }, 201),
  });
  assert.equal(emailChange.status, 201);
  assert.match(emailChange.headers.get("set-cookie") ?? "", new RegExp(`${adminCookieNames.session}=${session}`));
});

test("credential proof failures preserve browser cookies while expired sessions clear them", async () => {
  const csrf = token(); const session = token();
  const cookies = `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`;
  const wrongProof = await changePasswordRoute(request("/api/admin/auth/password/change", {
    currentPassword: "current password phrase", code: "123456", newPassword: "new password phrase",
  }, cookies, csrf), { ...dependencies, fetcher: async () => response({ error: { code: "CREDENTIAL_PROOF_INVALID" } }, 403) });
  assert.equal(wrongProof.status, 403);
  assert.equal(wrongProof.headers.get("set-cookie"), null, "a rejected password/MFA proof does not clear an otherwise valid browser session");

  const expiredSession = await changePasswordRoute(request("/api/admin/auth/password/change", {
    currentPassword: "current password phrase", code: "123456", newPassword: "new password phrase",
  }, cookies, csrf), { ...dependencies, fetcher: async () => response({ error: { code: "SESSION_EXPIRED" } }, 401) });
  assert.equal(expiredSession.status, 401);
  const deletedSessionCookie = expiredSession.headers.getSetCookie().find((cookie) => cookie.startsWith(`${adminCookieNames.session}=`));
  assert.ok(deletedSessionCookie, "an expired API session still clears the browser cookie");
  assert.match(deletedSessionCookie, new RegExp(`^${adminCookieNames.session}=;`), "the deleted session cookie has an empty value");
  assert.match(deletedSessionCookie, /(?:^|;)\s*Max-Age=0(?:;|$)/i, "the deleted session cookie expires immediately");
});

test("business settings BFF forwards owner updates with session and CSRF credentials", async () => {
  const csrf = token();
  const session = token();
  const input = {
    expectedVersion: null,
    businessName: "Auray Atelier",
    supportEmail: "support@example.test",
    supportPhone: "+2348012345678",
    whatsappUrl: "https://wa.me/2348012345678",
    businessAddress: "Lagos, Nigeria",
    lowStockThreshold: 5,
  };
  let forwardedUrl = "";
  let forwardedHeaders: Headers | undefined;
  let forwardedBody = "";
  const result = await businessSettingsRoute(
    request("/api/admin/settings/business", input, `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, csrf, "PUT"),
    {
      ...dependencies,
      fetcher: async (url, init) => {
        forwardedUrl = String(url);
        forwardedHeaders = new Headers(init?.headers);
        forwardedBody = String(init?.body);
        return response({ data: { ...input, version: 1 } });
      },
    },
  );
  assert.equal(result.status, 200);
  assert.equal(forwardedUrl, "https://api.example.test/v1/admin/settings/business");
  assert.equal(forwardedHeaders?.get("authorization"), `Bearer ${session}`);
  assert.equal(forwardedHeaders?.get("x-csrf-token"), csrf);
  assert.deepEqual(JSON.parse(forwardedBody), input);
});

test("business settings BFF rejects unsupported owner fields before forwarding", async () => {
  const csrf = token();
  let calls = 0;
  const result = await businessSettingsRoute(
    request("/api/admin/settings/business", {
      expectedVersion: null,
      businessName: "Auray Atelier",
      supportEmail: null,
      supportPhone: null,
      whatsappUrl: null,
      businessAddress: null,
      lowStockThreshold: 5,
      supportHours: "Weekdays",
    }, `${adminCookieNames.session}=${token()}; ${adminCookieNames.csrf}=${csrf}`, csrf, "PUT"),
    { ...dependencies, fetcher: async () => { calls += 1; return response({ data: null }); } },
  );
  assert.equal(result.status, 400);
  assert.equal((await result.json() as { error: { code: string } }).error.code, "BUSINESS_SETTINGS_INPUT_INVALID");
  assert.equal(calls, 0);
});

test("business settings BFF preserves only safe conflict and field validation metadata", async () => {
  const csrf = token();
  const cookies = adminCookieNames.session + "=" + token() + "; " + adminCookieNames.csrf + "=" + csrf;
  const input = {
    expectedVersion: 1,
    businessName: "Auray Atelier",
    supportEmail: null,
    supportPhone: null,
    whatsappUrl: null,
    businessAddress: null,
    lowStockThreshold: 5,
  };
  for (const currentVersion of [2, null]) {
    const result = await businessSettingsRoute(
      request("/api/admin/settings/business", input, cookies, csrf, "PUT"),
      {
        ...dependencies,
        fetcher: async () => response({ code: "BUSINESS_SETTINGS_VERSION_CONFLICT", currentVersion, secret: "must not escape" }, 409),
      },
    );
    const conflictBody = await result.json() as { error: Record<string, unknown> };
    assert.equal(result.status, 409);
    assert.equal(conflictBody.error.code, "BUSINESS_SETTINGS_VERSION_CONFLICT");
    assert.equal(conflictBody.error.currentVersion, currentVersion);
    assert.equal("secret" in conflictBody.error, false);
  }
  const invalid = await businessSettingsRoute(
    request("/api/admin/settings/business", input, cookies, csrf, "PUT"),
    {
      ...dependencies,
      fetcher: async () => response({
        code: "VALIDATION_FAILED",
        fieldErrors: [
          { path: "supportPhone", code: "INVALID_VALUE", message: "private detail" },
          { path: "authorization", code: "SECRET", message: "private detail" },
        ],
      }, 422),
    },
  );
  const body = await invalid.json() as { error: Record<string, unknown> };
  assert.equal(invalid.status, 422);
  assert.deepEqual(body.error.fieldErrors, [{ path: "supportPhone", code: "INVALID_VALUE", message: "Invalid value." }]);
  assert.doesNotMatch(JSON.stringify(body), /private detail|authorization|SECRET/);
});

test("variant BFF preserves only known structured SKU and option conflicts with safe messages", async () => {
  const csrf = token();
  const productId = "00000000-0000-4000-8000-000000000001";
  const cookies = `${adminCookieNames.session}=${token()}; ${adminCookieNames.csrf}=${csrf}`;
  for (const [code, message] of [
    ["SKU_CONFLICT", "That SKU is already in use. Enter a different SKU and try again."],
    ["VARIANT_OPTIONS_CONFLICT", "A variant with this size and colour already exists for this product. Change the size or colour."],
  ]) {
    const result = await variantsRoute(
      request(`/api/admin/catalog/products/${productId}/variants`, { sku: "LINEN-OLIVE-M", size: "M", color: "Olive", priceKobo: 1000 }, cookies, csrf),
      { params: Promise.resolve({ productId }) },
      { ...dependencies, fetcher: async () => response({ code, correlationId: token() }, 409) },
    );
    assert.equal(result.status, 409);
    assert.deepEqual(await result.json(), { error: { code, message } });
  }
  const unknown = await variantsRoute(
    request(`/api/admin/catalog/products/${productId}/variants`, { sku: "LINEN-OLIVE-M", size: "M", color: "Olive", priceKobo: 1000 }, cookies, csrf),
    { params: Promise.resolve({ productId }) },
    { ...dependencies, fetcher: async () => response({ code: "SKU_CONFLICT", detail: "private database detail" }, 500) },
  );
  assert.equal(unknown.status, 500);
  assert.deepEqual(await unknown.json(), { error: { code: "OWNER_REQUEST_FAILED", message: "The owner service is temporarily unavailable." } });
});

test("catalogue adapter carries structured API conflicts through the BFF into owner feedback", async () => {
  const productId = "00000000-0000-4000-8000-000000000001";
  const csrf = token();
  const session = token();
  const cookies = `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`;
  const previousFetch = globalThis.fetch;
  const previousCookie = Object.getOwnPropertyDescriptor(document, "cookie");
  let upstreamCode = "SKU_CONFLICT";
  Object.defineProperty(document, "cookie", { configurable: true, get: () => `${adminCookieNames.csrf}=${csrf}` });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "https://admin.example.test");
    const incoming = new Request(url, {
      method: init?.method,
      headers: new Headers({ ...Object.fromEntries(new Headers(init?.headers)), origin: dependencies.env.ADMIN_PUBLIC_ORIGIN!, cookie: cookies }),
      body: init?.body as BodyInit | null | undefined,
    });
    return variantsRoute(incoming, { params: Promise.resolve({ productId }) }, {
      ...dependencies,
      fetcher: async () => response({ code: upstreamCode }, 409),
    });
  };
  try {
    for (const [code, expected] of [
      ["SKU_CONFLICT", "That SKU is already in use. Enter a different SKU and try again."],
      ["VARIANT_OPTIONS_CONFLICT", "A variant with this size and colour already exists for this product. Change the size or colour."],
    ]) {
      upstreamCode = code;
      await assert.rejects(
        apiCatalogueAdapter.createVariant(productId, { sku: "SKU-X", size: "M", color: "Olive", priceKobo: 1000 }),
        (error: unknown) => error instanceof CatalogueError && error.code === code && error.status === 409 && userMessage(error) === expected,
      );
    }
  } finally {
    globalThis.fetch = previousFetch;
    if (previousCookie) Object.defineProperty(document, "cookie", previousCookie);
    else Reflect.deleteProperty(document, "cookie");
  }
});

test("owner BFF forwards multipart image bodies without exposing API credentials to the browser", async () => {
  const csrf = token(); const form = new FormData(); form.set("file", new File([new Uint8Array([1,2,3])], "sample.png", { type: "image/png" })); form.set("altText", "Test garment");
  const req = new Request("https://admin.example.test/api/admin/catalog/products/example/media", { method: "POST", headers: { origin: dependencies.env.ADMIN_PUBLIC_ORIGIN!, cookie: `${adminCookieNames.session}=${token()}; ${adminCookieNames.csrf}=${csrf}`, "x-csrf-token": csrf, "x-auray-client-address": "203.0.113.12", "x-auray-client-address-signature": createHmac("sha256", Buffer.from(proxyKey, "base64url")).update(`auray-admin-proxy-address-v1\0${"203.0.113.12"}`).digest("base64url") }, body: form });
  let upstreamHeaders: Headers | undefined; let upstreamBody: unknown;
  const result = await callAdminApi(req, "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000001/media", "POST", "session", form, {
    ...dependencies,
    fetcher: async (_input, init) => { upstreamHeaders = new Headers(init?.headers); upstreamBody = init?.body; return response({ data: { id: "media" } }); },
  });
  assert.ok(!(result instanceof Response));
  assert.equal(upstreamBody instanceof FormData, true);
  assert.equal(upstreamHeaders?.has("content-type"), false);
  assert.equal(upstreamHeaders?.has("x-auray-bff-key"), true);
  assert.equal(upstreamHeaders?.has("authorization"), true);
});

test("product media BFF parses mixed-case and lowercase multipart boundaries", async () => {
  for (const boundary of ["AurayBoundary123", "aurayboundary123"]) {
    const csrf = token();
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.png"\r\nContent-Type: image/png\r\n\r\nimage-bytes\r\n--${boundary}\r\nContent-Disposition: form-data; name="altText"\r\n\r\nTest garment\r\n--${boundary}--\r\n`;
    const address = "203.0.113.12";
    const signature = createHmac("sha256", Buffer.from(proxyKey, "base64url")).update(`auray-admin-proxy-address-v1\0${address}`).digest("base64url");
    const req = new Request("https://admin.example.test/api/admin/catalog/products/00000000-0000-4000-8000-000000000001/media", {
      method: "POST",
      headers: {
        origin: dependencies.env.ADMIN_PUBLIC_ORIGIN!,
        cookie: `${adminCookieNames.session}=${token()}; ${adminCookieNames.csrf}=${csrf}`,
        "x-csrf-token": csrf,
        "x-auray-client-address": address,
        "x-auray-client-address-signature": signature,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      body,
    });
    let forwarded: FormData | undefined;
    const result = await productMediaRoute(req, { params: Promise.resolve({ productId: "00000000-0000-4000-8000-000000000001" }) }, {
      ...dependencies,
      fetcher: async (_input, init) => { forwarded = init?.body as FormData; return response({ data: { id: "media" } }); },
    });
    assert.equal(result.status, 200, `${boundary} parses successfully`);
    assert.equal(forwarded?.get("altText"), "Test garment");
    assert.equal((forwarded?.get("file") as File | null)?.name, "sample.png");
  }
});

test("production accepts only the verified Compose private HTTP API origin, never public HTTP", async () => {
  const sessionRequest = new Request("https://admin.example.test/api/admin/auth/session", {
    headers: { cookie: `${adminCookieNames.session}=${token()}` },
  });
  const call = (envOverrides: Record<string, string | undefined>) => {
    let upstreamCalls = 0;
    return {
      run: async () => {
        const result = await callAdminApi(sessionRequest, "/v1/admin/auth/session", "GET", "session", undefined, {
          ...dependencies,
          env: { ...dependencies.env, ...envOverrides },
          fetcher: async (input) => {
            upstreamCalls += 1;
            assert.equal(String(input), "http://api:4000/v1/admin/auth/session");
            return response({ data: { ok: true } });
          },
        });
        return { result, calls: upstreamCalls };
      },
    };
  };
  const approved = await call({ ADMIN_API_ORIGIN: "http://api:4000", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true" }).run();
  assert.equal(approved.calls, 1);
  assert.ok(!(approved.result instanceof Response));

  for (const overrides of [
    { ADMIN_API_ORIGIN: "http://api:4000", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "false" },
    { ADMIN_API_ORIGIN: "http://external.example.test:4000", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true" },
    { ADMIN_API_ORIGIN: "http://localhost:4000", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true" },
    { ADMIN_API_ORIGIN: "http://api:4001", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true" },
    { ADMIN_API_ORIGIN: "http://api:4000", ADMIN_PUBLIC_ORIGIN: "http://admin.example.test", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true" },
  ]) {
    const rejected = await call(overrides).run();
    assert.equal(rejected.calls, 0);
    assert.ok(rejected.result instanceof Response);
    assert.equal(rejected.result.status, 503);
  }
});

test("production BFF fails closed until the private API network is verified", async () => {
  let calls = 0;
  const result = await callAdminApi(request("/api/admin/catalog/categories", {}, `${adminCookieNames.session}=${token()}`), "/v1/admin/catalog/categories", "GET", "session", undefined, {
    ...dependencies,
    env: { ...dependencies.env, ADMIN_API_PRIVATE_NETWORK_VERIFIED: "" },
    fetcher: async () => { calls += 1; return response({}); },
  });
  assert.ok(result instanceof Response);
  assert.equal(result.status, 503);
  assert.equal(calls, 0);
});

test("BFF request parsing enforces the byte limit and rejects malformed UTF-8", async () => {
  const oversized = await readJsonObject(new Request("https://admin.example.test/api/admin/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ value: "x".repeat(100) }),
  }), 32);
  assert.ok(oversized instanceof Response);
  assert.equal(oversized.status, 413);
  const malformed = new Request("https://admin.example.test/api/admin/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new Uint8Array([0xc3, 0x28]),
  });
  const malformedResult = await readJsonObject(malformed);
  assert.ok(malformedResult instanceof Response);
  assert.equal(malformedResult.status, 400);
});

test("login keeps challenge credentials in host-only HttpOnly cookies and strips them from JSON", async () => {
  const challengeToken = token();
  const challengeCsrfToken = token();
  let apiHeaders: Headers | undefined;
  let apiBody: unknown;
  const loginRequest = request("/api/admin/auth/login", { email: "owner@example.test", password: "a long test password" });
  loginRequest.headers.set("x-auray-client-id", "browser-selected-identity");
  loginRequest.headers.set("x-forwarded-for", "198.51.100.99");
  const result = await loginRoute(loginRequest, {
    ...dependencies,
    fetcher: async (input, init) => {
      assert.equal(String(input), "https://api.example.test/v1/admin/auth/login");
      apiHeaders = new Headers(init?.headers);
      apiBody = JSON.parse(String(init?.body));
      return response({ challengeToken, challengeCsrfToken, expiresInSeconds: 300, nextStep: "verify" });
    },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { nextStep: "verify", expiresInSeconds: 300 });
  assert.deepEqual(apiBody, { email: "owner@example.test", password: "a long test password" });
  assert.equal(apiHeaders?.get("x-auray-bff-key"), key);
  assert.equal(apiHeaders?.get("authorization"), null);
  assert.equal(apiHeaders?.get("origin"), "https://admin.example.test");
  assert.match(apiHeaders?.get("x-auray-client-id") ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(apiHeaders?.get("x-auray-client-id"), "203.0.113.12");
  assert.notEqual(apiHeaders?.get("x-auray-client-id"), "browser-selected-identity");
  assert.equal(apiHeaders?.get("x-forwarded-for"), null);
  assert.equal(apiHeaders?.get("cookie"), null);
  const cookies = result.headers.getSetCookie();
  assert.ok(cookies.some((value) => value.startsWith(`${adminCookieNames.challenge}=${challengeToken};`) && value.includes("HttpOnly") && value.includes("Path=/") && value.includes("SameSite=Strict")));
  assert.ok(cookies.some((value) => value.startsWith(`${adminCookieNames.csrf}=${challengeCsrfToken};`) && !value.includes("HttpOnly")));
});

test("MFA forwards the exact browser CSRF header and hides the session token", async () => {
  const challengeToken = token();
  const csrf = token();
  const sessionToken = token();
  const sessionCsrf = token();
  let upstreamBody: unknown;
  let upstreamHeaders: Headers | undefined;
  const result = await verifyMfaRoute(request("/api/admin/auth/mfa/verify", { code: "123456" }, `${adminCookieNames.challenge}=${challengeToken}; ${adminCookieNames.csrf}=${csrf}`, csrf), {
    ...dependencies,
    fetcher: async (_input, init) => {
      upstreamHeaders = new Headers(init?.headers);
      upstreamBody = JSON.parse(String(init?.body));
      return response({ sessionToken, csrfToken: sessionCsrf, idleTimeoutSeconds: 43_200 });
    },
  });
  assert.equal(result.status, 200);
  const responseBody = await result.json();
  assert.deepEqual(responseBody, { idleTimeoutSeconds: 43_200 });
  assert.deepEqual(upstreamBody, { code: "123456", challengeToken });
  assert.equal(upstreamHeaders?.get("x-csrf-token"), csrf);
  assert.equal(upstreamHeaders?.get("authorization"), null);
  assert.ok(result.headers.getSetCookie().some((value) => value.startsWith(`${adminCookieNames.session}=${sessionToken};`) && value.includes("HttpOnly")));
  assert.ok(result.headers.getSetCookie().some((value) => value.startsWith(`${adminCookieNames.csrf}=${sessionCsrf};`) && value.includes("Max-Age=43200") && !value.includes("HttpOnly")));
  assert.ok(!JSON.stringify(responseBody).includes(sessionToken));
});

test("missing or mismatched browser CSRF proof never reaches the owner API", async () => {
  let calls = 0;
  const csrf = token();
  const result = await verifyMfaRoute(request("/api/admin/auth/mfa/verify", { code: "123456" }, `${adminCookieNames.challenge}=${token()}; ${adminCookieNames.csrf}=${csrf}`, token()), {
    ...dependencies,
    fetcher: async () => { calls += 1; return response({}); },
  });
  assert.equal(result.status, 403);
  assert.equal(calls, 0);
});

test("same-origin validation and trusted client identity fail closed", async () => {
  let calls = 0;
  const badOrigin = new Request("https://admin.example.test/api/admin/auth/login", {
    method: "POST",
    headers: { origin: "https://evil.example.test", "content-type": "application/json" },
    body: JSON.stringify({ email: "owner@example.test", password: "a long test password" }),
  });
  const originResult = await loginRoute(badOrigin, { ...dependencies, fetcher: async () => { calls += 1; return response({}); } });
  assert.equal(originResult.status, 403);
  const noClient = new Request("https://admin.example.test/api/admin/auth/login", {
    method: "POST",
    headers: { origin: "https://admin.example.test", "content-type": "application/json" },
    body: JSON.stringify({ email: "owner@example.test", password: "a long test password" }),
  });
  const clientResult = await loginRoute(noClient, { ...dependencies, fetcher: async () => { calls += 1; return response({}); } });
  assert.equal(clientResult.status, 503);
  assert.equal(calls, 0);

  const forgedAddress = new Request("https://admin.example.test/api/admin/auth/login", {
    method: "POST",
    headers: { origin: "https://admin.example.test", "content-type": "application/json", "x-auray-client-address": "198.51.100.27", "x-auray-client-address-signature": createHmac("sha256", Buffer.from(proxyKey, "base64url")).update(`auray-admin-proxy-address-v1\0${"203.0.113.12"}`).digest("base64url") },
    body: JSON.stringify({ email: "owner@example.test", password: "a long test password" }),
  });
  const forgedResult = await loginRoute(forgedAddress, { ...dependencies, fetcher: async () => { calls += 1; return response({}); } });
  assert.equal(forgedResult.status, 503);
  assert.equal(calls, 0);

  const unsignedAddress = new Request("https://admin.example.test/api/admin/auth/login", {
    method: "POST",
    headers: { origin: "https://admin.example.test", "content-type": "application/json", "x-auray-client-address": "203.0.113.12" },
    body: JSON.stringify({ email: "owner@example.test", password: "a long test password" }),
  });
  const unsignedResult = await loginRoute(unsignedAddress, { ...dependencies, fetcher: async () => { calls += 1; return response({}); } });
  assert.equal(unsignedResult.status, 503);
  assert.equal(calls, 0);
});

test("Vercel ingress signs only its platform client IP and still requires verified HTTPS transport", async () => {
  const address = "203.0.113.44";
  const env = {
    ...dependencies.env,
    ADMIN_API_PRIVATE_NETWORK_VERIFIED: "false",
    ADMIN_API_HTTPS_TRANSPORT_VERIFIED: "true",
    ADMIN_TRUSTED_CLIENT_ADDRESS_SOURCE: "vercel",
    VERCEL: "1",
  } as NodeJS.ProcessEnv;
  const req = new Request("https://admin.example.test/api/admin/auth/login", {
    method: "POST",
    headers: {
      origin: "https://admin.example.test",
      "content-type": "application/json",
      "x-vercel-forwarded-for": address,
      "x-auray-client-address": "198.51.100.27",
      "x-auray-client-address-signature": token(),
    },
    body: JSON.stringify({ email: "owner@example.test", password: "example" }),
  });
  let clientId = "";
  const result = await callAdminApi(req, "/v1/admin/auth/login", "POST", "none", { email: "owner@example.test", password: "example" }, {
    ...dependencies,
    env,
    fetcher: async (_input, init) => {
      clientId = new Headers(init?.headers).get("x-auray-client-id") ?? "";
      return response({});
    },
  });
  assert.equal(result.status, 200);
  assert.equal(clientId, createHmac("sha256", Buffer.from(dependencies.env.ADMIN_CLIENT_ID_HMAC_KEY!, "base64url"))
    .update(`auray-admin-client-v1\0${address}`).digest("base64url"));
});

test("Vercel ingress rejects missing, malformed, chained, or non-Vercel client identity", async () => {
  let calls = 0;
  const invalidCases: Array<[string | undefined, string]> = [["1", ""], ["1", "not-an-ip"], ["1", "203.0.113.1, 198.51.100.1"], [undefined, "203.0.113.1"]];
  for (const [platform, address] of invalidCases) {
    const env = {
      ...dependencies.env,
      ADMIN_TRUSTED_CLIENT_ADDRESS_SOURCE: "vercel",
      VERCEL: platform,
    } as NodeJS.ProcessEnv;
    const req = new Request("https://admin.example.test/api/admin/auth/login", {
      method: "POST",
      headers: { origin: "https://admin.example.test", "content-type": "application/json", "x-vercel-forwarded-for": address },
      body: JSON.stringify({ email: "owner@example.test", password: "example" }),
    });
    const result = await callAdminApi(req, "/v1/admin/auth/login", "POST", "none", { email: "owner@example.test", password: "example" }, {
      ...dependencies,
      env,
      fetcher: async () => { calls += 1; return response({}); },
    });
    assert.ok(result instanceof Response);
    assert.equal(result.status, 503);
  }
  assert.equal(calls, 0);
});

test("HTTPS transport verification cannot authorize an insecure API origin", async () => {
  let calls = 0;
  const result = await callAdminApi(request("/api/admin/proxy", {}), "/v1/admin/orders", "GET", "session", undefined, {
    ...dependencies,
    env: {
      ...dependencies.env,
      ADMIN_API_ORIGIN: "http://api:4000",
      ADMIN_API_PRIVATE_NETWORK_VERIFIED: "false",
      ADMIN_API_HTTPS_TRANSPORT_VERIFIED: "true",
    },
    fetcher: async () => { calls += 1; return response({ data: [] }); },
  });
  assert.ok(result instanceof Response);
  assert.equal(result.status, 503);
  assert.equal(calls, 0);
});

test("trusted IPv6 identity is canonical before signature verification and pseudonymization", async () => {
  const canonicalIds: string[] = [];
  for (const [address, canonicalAddress] of [
    ["2001:0DB8:0:0:0:0:0:1", "2001:db8::1"],
    ["2001:db8::1", "2001:db8::1"],
    ["192.0.2.1", "192.0.2.1"],
    ["::ffff:c000:201", "192.0.2.1"],
  ]) {
    const signature = createHmac("sha256", Buffer.from(proxyKey, "base64url"))
      .update(`auray-admin-proxy-address-v1\0${canonicalAddress}`)
      .digest("base64url");
    const req = new Request("https://admin.example.test/api/admin/auth/login", {
      method: "POST",
      headers: {
        origin: dependencies.env.ADMIN_PUBLIC_ORIGIN!,
        "content-type": "application/json",
        "x-auray-client-address": address,
        "x-auray-client-address-signature": signature,
        "x-forwarded-for": "198.51.100.99",
      },
      body: JSON.stringify({ email: "owner@example.test", password: "example" }),
    });
    const result = await callAdminApi(req, "/v1/admin/auth/login", "POST", "none", { email: "owner@example.test", password: "example" }, {
      ...dependencies,
      fetcher: async (_input, init) => {
        canonicalIds.push(new Headers(init?.headers).get("x-auray-client-id") ?? "");
        return response({});
      },
    });
    assert.equal(result.status, 200);
  }
  assert.equal(canonicalIds.length, 4);
  assert.equal(canonicalIds[0], canonicalIds[1]);
  assert.equal(canonicalIds[2], canonicalIds[3]);
});

test("failed logout preserves credentials for retry, while successful logout clears them", async () => {
  const session = token();
  const csrf = token();
  const cookies = `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`;
  const failure = await logoutRoute(request("/api/admin/auth/logout", {}, cookies, csrf), { ...dependencies, fetcher: async () => response({ error: { code: "INTERNAL" } }, 503) });
  assert.equal(failure.status, 503);
  assert.equal(failure.headers.getSetCookie().length, 0);
  const success = await logoutRoute(request("/api/admin/auth/logout", {}, cookies, csrf), { ...dependencies, fetcher: async () => response({ ok: true }) });
  assert.equal(success.status, 200);
  assert.equal(success.headers.getSetCookie().length, 4);
  assert.ok(success.headers.getSetCookie().every((value) => value.includes("Max-Age=0")));
});

test("expired owner sessions clear the browser credentials and never cache session data", async () => {
  const result = await sessionRoute(new Request("https://admin.example.test/api/admin/auth/session", {
    headers: { cookie: `${adminCookieNames.session}=${token()}` },
  }), { ...dependencies, fetcher: async () => response({ error: { code: "SESSION_EXPIRED" } }, 401) });
  assert.equal(result.status, 401);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.headers.get("referrer-policy"), "no-referrer");
  assert.equal(result.headers.getSetCookie().length, 4);
  assert.ok(result.headers.getSetCookie().every((value) => value.includes("Max-Age=0") && value.includes("HttpOnly") || value.startsWith(`${adminCookieNames.csrf}=`) && value.includes("Max-Age=0")));
});

test("login, MFA, wrapped Nest session response and protected layout complete one authenticated flow", async () => {
  const challenge = token();
  const challengeCsrf = token();
  const session = token();
  const sessionCsrf = token();
  const email = "owner@example.test";
  const login = await loginRoute(request("/api/admin/auth/login", { email, password: "a long test password" }), {
    ...dependencies,
    fetcher: async () => response({ challengeToken: challenge, challengeCsrfToken: challengeCsrf, expiresInSeconds: 300, nextStep: "verify" }),
  });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { nextStep: "verify", expiresInSeconds: 300 });

  const loginCookies = login.headers.getSetCookie();
  const challengeCookie = loginCookies.find((value) => value.startsWith(`${adminCookieNames.challenge}=`))!.split(";", 1)[0]!;
  const challengeCsrfCookie = loginCookies.find((value) => value.startsWith(`${adminCookieNames.csrf}=`))!.split(";", 1)[0]!;
  const mfa = await verifyMfaRoute(request("/api/admin/auth/mfa/verify", { code: "123456" }, `${challengeCookie}; ${challengeCsrfCookie}`, challengeCsrf), {
    ...dependencies,
    fetcher: async (_input, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { code: "123456", challengeToken: challenge });
      return response({ sessionToken: session, csrfToken: sessionCsrf, idleTimeoutSeconds: 43_200 });
    },
  });
  assert.equal(mfa.status, 200);
  const mfaCookies = mfa.headers.getSetCookie();
  const sessionCookie = mfaCookies.find((value) => value.startsWith(`${adminCookieNames.session}=`))!.split(";", 1)[0]!;
  const sessionCsrfCookie = mfaCookies.find((value) => value.startsWith(`${adminCookieNames.csrf}=`))!.split(";", 1)[0]!;
  const sessionRequest = new Request("https://admin.example.test/api/admin/auth/session", { headers: { cookie: `${sessionCookie}; ${sessionCsrfCookie}` } });
  const checked = await sessionRoute(sessionRequest, {
    ...dependencies,
    fetcher: async (input, init) => {
      assert.equal(String(input), "https://api.example.test/v1/admin/auth/session");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${session}`);
      return response({ data: { ownerId: 1, email } });
    },
  });
  const checkedPayload = await checked.json();
  assert.deepEqual(checkedPayload, { data: { ownerId: 1, email } });
  const owner = parseOwnerSessionPayload(checkedPayload);
  assert.deepEqual(owner, { ownerId: 1, email });
  const checkedCookies = checked.headers.getSetCookie();
  assert.ok(checkedCookies.some((value) => value.startsWith(`${adminCookieNames.session}=${session};`) && value.includes("Max-Age=43200") && value.includes("HttpOnly")));
  assert.ok(checkedCookies.some((value) => value.startsWith(`${adminCookieNames.csrf}=${sessionCsrf};`) && value.includes("Max-Age=43200") && !value.includes("HttpOnly")));

  const content = "protected catalogue page";
  let sessionChecked = false;
  const rendered = await authorizeOwnerContent(content, async () => { sessionChecked = true; return owner; }, () => { throw new Error("Protected route rejected an authenticated owner."); }, "production");
  assert.equal(sessionChecked, true);
  assert.equal(rendered, content);
});

test("an active authenticated session renews both cookies beyond the original 12-hour window", async () => {
  const challenge = token();
  const challengeCsrf = token();
  const session = token();
  const csrf = token();
  const jar = createCookieJar();
  const authenticated = await verifyMfaRoute(request("/api/admin/auth/mfa/verify", { code: "123456" }, `${adminCookieNames.challenge}=${challenge}; ${adminCookieNames.csrf}=${challengeCsrf}`, challengeCsrf), {
    ...dependencies,
    fetcher: async () => response({ sessionToken: session, csrfToken: csrf, idleTimeoutSeconds: 43_200 }),
  });
  assert.equal(authenticated.status, 200);
  jar.apply(authenticated);
  assert.ok(jar.has(adminCookieNames.session));
  assert.ok(jar.has(adminCookieNames.csrf));

  for (let window = 0; window < 2; window += 1) {
    jar.advance(43_199);
    if (window === 1) assert.ok(jar.time() > 43_200 * 1_000, "the original cookie window has elapsed");
    const cookieHeader = jar.header();
    assert.match(cookieHeader, new RegExp(`${adminCookieNames.session}=${session}`));
    assert.match(cookieHeader, new RegExp(`${adminCookieNames.csrf}=${csrf}`));
    const checked = await sessionRoute(new Request("https://admin.example.test/api/admin/auth/session", { headers: { cookie: cookieHeader } }), {
      ...dependencies,
      fetcher: async (_input, init) => {
        assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${session}`);
        return response({ data: { ownerId: 1, email: "owner@example.test" } });
      },
    });
    assert.equal(checked.status, 200);
    const renewed = checked.headers.getSetCookie();
    assert.equal(renewed.length, 2);
    assert.ok(renewed.some((value) => value.startsWith(`${adminCookieNames.session}=${session};`) && value.includes("Max-Age=43200") && value.includes("HttpOnly")));
    assert.ok(renewed.some((value) => value.startsWith(`${adminCookieNames.csrf}=${csrf};`) && value.includes("Max-Age=43200") && !value.includes("HttpOnly")));
    jar.apply(checked);
  }

  assert.ok(jar.time() > 43_200 * 1_000);
  assert.ok(jar.has(adminCookieNames.session));
  assert.ok(jar.has(adminCookieNames.csrf));
});

test("unsuccessful upstream responses never renew either owner cookie", async () => {
  const session = token();
  const csrf = token();
  const variantId = "123e4567-e89b-42d3-a456-426614174000";
  for (const status of [400, 401, 403, 409, 422, 500, 503]) {
    const result = await variantByIdRoute(request(`/api/admin/catalog/variants/${variantId}`, { onHand: 4 }, `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, csrf, "PUT"), { params: Promise.resolve({ id: variantId }) }, {
      ...dependencies,
      fetcher: async () => response({ error: { code: "UPSTREAM_FAILURE" } }, status),
    });
    assert.equal(result.status, status, `preserve upstream status ${status}`);
    assert.deepEqual(result.headers.getSetCookie(), [], `do not renew cookies for upstream status ${status}`);
  }
});

test("recovery keeps the grant HttpOnly and does not accept a browser-selected credential", async () => {
  const challenge = token();
  const csrf = token();
  const grant = token();
  const grantCsrf = token();
  let forwardedBody: unknown;
  const result = await recoverMfaRoute(request("/api/admin/auth/mfa/recovery", { recoveryCode: "A".repeat(22) }, `${adminCookieNames.challenge}=${challenge}; ${adminCookieNames.csrf}=${csrf}`, csrf), {
    ...dependencies,
    fetcher: async (_input, init) => {
      forwardedBody = JSON.parse(String(init?.body));
      return response({ recoveryGrantToken: grant, recoveryGrantCsrfToken: grantCsrf, expiresInSeconds: 900, nextStep: "enroll" });
    },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(forwardedBody, { recoveryCode: "A".repeat(22), challengeToken: challenge });
  assert.deepEqual(await result.json(), { nextStep: "enroll", expiresInSeconds: 900 });
  assert.ok(result.headers.getSetCookie().some((value) => value.startsWith(`${adminCookieNames.recovery}=${grant};`) && value.includes("HttpOnly")));
  assert.ok(result.headers.getSetCookie().some((value) => value.startsWith(`${adminCookieNames.csrf}=${grantCsrf};`) && !value.includes("HttpOnly")));
});

test("MFA response validation fails closed without setting an unverified session cookie", async () => {
  const csrf = token();
  const result = await verifyMfaRoute(request("/api/admin/auth/mfa/verify", { code: "123456" }, `${adminCookieNames.challenge}=${token()}; ${adminCookieNames.csrf}=${csrf}`, csrf), {
    ...dependencies,
    fetcher: async () => response({ sessionToken: "not-an-opaque-token", csrfToken: token() }),
  });
  assert.equal(result.status, 502);
  assert.equal(result.headers.getSetCookie().length, 0);
});

test("catalogue stock BFF accepts a stock-only update and forwards the authenticated session", async () => {
  const session = token();
  const csrf = token();
  const variantId = "123e4567-e89b-42d3-a456-426614174000";
  let upstreamUrl = "";
  let upstreamBody: unknown;
  let upstreamHeaders: Headers | undefined;
  const result = await variantByIdRoute(request(`/api/admin/catalog/variants/${variantId}`, { onHand: 4 }, `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, csrf, "PUT"), { params: Promise.resolve({ id: variantId }) }, {
    ...dependencies,
    fetcher: async (input, init) => {
      upstreamUrl = String(input);
      upstreamBody = JSON.parse(String(init?.body));
      upstreamHeaders = new Headers(init?.headers);
      return response({ data: { id: variantId, onHand: 4 } });
    },
  });
  assert.equal(result.status, 200);
  assert.equal(upstreamUrl, `https://api.example.test/v1/admin/catalog/variants/${variantId}`);
  assert.deepEqual(upstreamBody, { onHand: 4 });
  assert.equal(upstreamHeaders?.get("authorization"), `Bearer ${session}`);
  assert.equal(upstreamHeaders?.get("x-csrf-token"), csrf);
  assert.ok(result.headers.getSetCookie().some((value) => value.startsWith(`${adminCookieNames.session}=${session};`) && value.includes("Max-Age=43200") && value.includes("HttpOnly")));
  assert.ok(result.headers.getSetCookie().some((value) => value.startsWith(`${adminCookieNames.csrf}=${csrf};`) && value.includes("Max-Age=43200") && !value.includes("HttpOnly")));

  let invalidCalls = 0;
  const invalid = await variantByIdRoute(request(`/api/admin/catalog/variants/${variantId}`, { onHand: 4, available: 99 }, `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, csrf, "PUT"), { params: Promise.resolve({ id: variantId }) }, {
    ...dependencies,
    fetcher: async () => { invalidCalls += 1; return response({}); },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalidCalls, 0);
});

test("policy publication requires and forwards the exact reviewed revision and active version", async () => {
  const session = token();
  const csrf = token();
  const activeVersionId = "123e4567-e89b-42d3-a456-426614174000";
  const body = { expectedRevision: 7, expectedActiveVersionId: activeVersionId, confirm: true };
  let upstreamBody: unknown;
  const result = await publishPolicyRoute(request("/api/admin/policies/publish", body, `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, csrf), {
    ...dependencies,
    fetcher: async (_input, init) => {
      upstreamBody = JSON.parse(String(init?.body));
      return response({ data: { version: 8 } });
    },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(upstreamBody, body);

  let invalidCalls = 0;
  const invalid = await publishPolicyRoute(request("/api/admin/policies/publish", { expectedRevision: 7, expectedActiveVersionId: activeVersionId, confirm: false }, `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, csrf), {
    ...dependencies,
    fetcher: async () => { invalidCalls += 1; return response({}); },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalidCalls, 0);
});
