import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import { customerCheckoutApiOrigin, handleCustomerAuth, handleCustomerOrderRequest, verifiedCustomerApiOrigin } from "../../src/server/customer-auth-bff.js";

const key = () => randomBytes(32).toString("base64url");
const sessionBinding = (csrf: string, env: NodeJS.ProcessEnv) => createHmac("sha256", Buffer.from(env.CUSTOMER_AUTH_BFF_KEY!, "base64url")).update(`auray-customer-session-binding-v1\0${csrf}`).digest("base64url");
const boundHeaders = (env: NodeJS.ProcessEnv, session = key(), csrf = key(), extra: Record<string, string> = {}) => ({
  headers: { cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-customer-session-binding": sessionBinding(csrf, env), ...extra },
  session, csrf,
});
const environment = () => ({
  NODE_ENV: "test",
  CUSTOMER_AUTH_ENABLED: "true",
  CUSTOMER_ORDER_ACCESS_ENABLED: "true",
  CUSTOMER_API_ORIGIN: "http://localhost:4000",
  CUSTOMER_PUBLIC_ORIGIN: "http://localhost:3000",
  CUSTOMER_AUTH_BFF_KEY_ID: "current",
  CUSTOMER_AUTH_BFF_KEY: key(),
  CUSTOMER_CLIENT_IP_HMAC_KEY: key(),
}) as NodeJS.ProcessEnv;

test("credentialed checkout requires both gates and the verified HTTPS customer destination", () => {
  const env = { ...environment(), NODE_ENV: "production" } as NodeJS.ProcessEnv;
  env.AURAY_API_URL = "http://api:4000";
  env.CUSTOMER_API_ORIGIN = "https://customer-api.example.test";
  env.CUSTOMER_AUTH_API_TRANSPORT_VERIFIED = "true";
  assert.equal(verifiedCustomerApiOrigin(env), "https://customer-api.example.test");
  assert.equal(customerCheckoutApiOrigin(env), "https://customer-api.example.test");
  env.CUSTOMER_AUTH_ENABLED = "false";
  assert.equal(customerCheckoutApiOrigin(env), undefined);
  env.CUSTOMER_AUTH_ENABLED = "true";
  env.CUSTOMER_ORDER_ACCESS_ENABLED = "false";
  assert.equal(customerCheckoutApiOrigin(env), undefined);
  env.CUSTOMER_ORDER_ACCESS_ENABLED = "true";
  env.CUSTOMER_API_ORIGIN = "http://api:4000";
  assert.equal(customerCheckoutApiOrigin(env), undefined);
  env.CUSTOMER_API_ORIGIN = "https://customer-api.example.test/path";
  assert.equal(customerCheckoutApiOrigin(env), undefined);
  env.CUSTOMER_API_ORIGIN = "https://customer-api.example.test";
  env.CUSTOMER_AUTH_API_TRANSPORT_VERIFIED = "false";
  assert.equal(customerCheckoutApiOrigin(env), undefined);
});

test("customer challenge BFF pins its route, binds one flow token and returns no browser credential", async () => {
  const env = environment();
  let receivedFlow: string | null = null;
  const request = new Request("http://localhost:3000/api/customer/auth/challenges", {
    method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: JSON.stringify({ email: "buyer@example.test" }),
  });
  const result = await handleCustomerAuth(request, "challenge", {
    env,
    fetcher: async (input, init) => {
      assert.equal(String(input), "http://localhost:4000/v1/customer/auth/challenges");
      const headers = new Headers(init?.headers);
      receivedFlow = headers.get("x-customer-auth-flow");
      assert.equal(headers.get("x-customer-bff-key"), env.CUSTOMER_AUTH_BFF_KEY);
      return Response.json({ accepted: true, challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", retryAfterSeconds: 60 }, { status: 202 });
    },
  });
  assert.equal(result.status, 202);
  const challengePayload = await result.json();
  assert.deepEqual(challengePayload, { accepted: true, challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", retryAfterSeconds: 60 });
  const flowCookie = result.headers.getSetCookie().find((value) => value.startsWith("__Secure-customer-auth-flow="));
  assert.ok(flowCookie);
  assert.match(flowCookie, /Path=\/api\/customer\/auth/);
  assert.match(flowCookie, /HttpOnly/);
  assert.equal(flowCookie.split(";", 1)[0]?.split("=", 2)[1], receivedFlow, "the cookie carries the same flow token forwarded to the API");
  assert.equal(JSON.stringify(challengePayload).includes("sessionBearer"), false);
});

test("customer order BFF uses fixed routes, scoped receipt proof, CSRF and private headers", async () => {
  const env = environment();
  const session = key();
  const csrf = key();
  const binding = sessionBinding(csrf, env);
  const guest = key();
  const reference = "AUR-ABCD1234";
  const request = new Request(`http://localhost:3000/api/receipt/${reference}/claim`, {
    method: "POST",
    headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}; auray_receipt_${reference}=${guest}`, "x-csrf-token": csrf, "x-customer-session-binding": binding },
  });
  const result = await handleCustomerOrderRequest(request, "claim", reference, {
    env,
    fetcher: async (input, init) => {
      assert.equal(String(input), `http://localhost:4000/v1/customer/orders/${reference}/claim`);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), `Bearer ${session}`);
      assert.equal(headers.get("x-csrf-token"), csrf);
      assert.equal(headers.get("x-customer-session-binding"), null, "session binding is checked at the BFF and is not forwarded as a credential");
      assert.equal(headers.get("x-guest-order-token"), guest);
      assert.equal(init?.body, undefined, "guest proof is never sent in a browser-visible body");
      return new Response(null, { status: 204 });
    },
  });
  assert.equal(result.status, 204);
  assert.equal(result.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(result.headers.get("referrer-policy"), "no-referrer");
  assert.match(result.headers.get("x-robots-tag") ?? "", /noindex/);
});

test("customer order BFF rejects a missing CSRF token and stays disabled by default", async () => {
  const env = environment();
  const request = new Request("http://localhost:3000/api/customer/orders", { headers: { cookie: `__Host-customer-session=${key()}` } });
  env.CUSTOMER_ORDER_ACCESS_ENABLED = "false";
  assert.equal((await handleCustomerOrderRequest(request, "list", undefined, { env })).status, 503);
  env.CUSTOMER_ORDER_ACCESS_ENABLED = "true";
  const bound = boundHeaders(env);
  const claim = new Request("http://localhost:3000/api/receipt/AUR-ABCD1234/claim", { method: "POST", headers: { origin: "http://localhost:3000", ...bound.headers } });
  assert.equal((await handleCustomerOrderRequest(claim, "claim", "AUR-ABCD1234", { env, fetcher: async () => { assert.fail("missing CSRF must be rejected locally"); } })).status, 403);
});

test("customer order BFF rejects a stale session binding before any upstream request", async () => {
  const env = environment();
  const session = key(), csrf = key(), replacedCsrf = key();
  const request = new Request("http://localhost:3000/api/customer/orders?limit=20", {
    headers: { cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-customer-session-binding": sessionBinding(replacedCsrf, env) },
  });
  let reachedApi = false;
  const result = await handleCustomerOrderRequest(request, "list", undefined, { env, fetcher: async () => { reachedApi = true; return Response.json({}); } });
  assert.equal(result.status, 409);
  assert.equal(reachedApi, false);
});

test("customer order BFF forwards only allowed order fields", async () => {
  const env = environment();
  const bound = boundHeaders(env);
  const request = new Request("http://localhost:3000/api/customer/orders?limit=1", bound);
  const result = await handleCustomerOrderRequest(request, "list", undefined, {
    env,
    fetcher: async () => Response.json({ items: [{
      reference: "AUR-ABCD1234", createdAt: "2026-12-19T10:00:00.000000Z", orderStatus: "paid", fulfilmentStatus: "processing", itemCount: 1,
      productTotal: { amountKobo: "12345", currency: "NGN" }, productPayment: { status: "paid" },
      originalPayment: { amountKobo: "12345", currency: "NGN" }, refund: { status: "partially_refunded", amountConfirmedKobo: "2500", estimatedArrival: "5–7 working days", request: { status: "pending", amountRequestedKobo: "5000" } },
      productSummary: [{ name: "Snapshot blouse", quantity: 1 }], deliveryEstimate: "Lagos: 4–5 working days",
      customerEmail: "private@example.test", providerReference: "provider-secret", internalCustomerId: key(),
    }], nextCursor: null, internal: "discard" }),
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { items: [{
    reference: "AUR-ABCD1234", createdAt: "2026-12-19T10:00:00.000000Z", orderStatus: "paid", fulfilmentStatus: "processing", itemCount: 1,
    productTotal: { amountKobo: "12345", currency: "NGN" }, productPayment: { status: "paid" },
    originalPayment: { amountKobo: "12345", currency: "NGN" }, refund: { status: "partially_refunded", amountConfirmedKobo: "2500", estimatedArrival: "5–7 working days", request: { status: "pending", amountRequestedKobo: "5000" } },
    productSummary: [{ name: "Snapshot blouse", quantity: 1 }], deliveryEstimate: "Lagos: 4–5 working days",
  }], nextCursor: null });
});

test("customer order BFF accepts the preceding API list projection without inventing summary fields", async () => {
  const env = environment();
  const bound = boundHeaders(env);
  const request = new Request("http://localhost:3000/api/customer/orders?limit=20", bound);
  const result = await handleCustomerOrderRequest(request, "list", undefined, {
    env,
    fetcher: async () => Response.json({ items: [{
      reference: "AUR-ABCD1234", createdAt: "2026-12-19T10:00:00.000000Z", orderStatus: "paid", fulfilmentStatus: "processing", itemCount: 2,
      productTotal: { amountKobo: "12345", currency: "NGN" }, productPayment: { status: "paid" },
      originalPayment: { amountKobo: "12345", currency: "NGN" }, refund: { status: "not_refunded", amountConfirmedKobo: "0", estimatedArrival: null, request: null },
    }], nextCursor: null }),
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { items: [{
    reference: "AUR-ABCD1234", createdAt: "2026-12-19T10:00:00.000000Z", orderStatus: "paid", fulfilmentStatus: "processing", itemCount: 2,
    productTotal: { amountKobo: "12345", currency: "NGN" }, productPayment: { status: "paid" },
    originalPayment: { amountKobo: "12345", currency: "NGN" }, refund: { status: "not_refunded", amountConfirmedKobo: "0", estimatedArrival: null, request: null },
  }], nextCursor: null });
});

test("customer order detail BFF accepts the actual API projection without list-only fields", async () => {
  const env = environment();
  const bound = boundHeaders(env);
  const request = new Request("http://localhost:3000/api/customer/orders/AUR-ABCD1234", bound);
  const result = await handleCustomerOrderRequest(request, "detail", "AUR-ABCD1234", {
    env,
    fetcher: async () => Response.json({ data: {
      reference: "AUR-ABCD1234", createdAt: "2026-12-19T10:00:00.000000Z", orderStatus: "paid", fulfilmentStatus: "processing",
      productTotal: { amountKobo: "12345", currency: "NGN" }, productPayment: { status: "paid" },
      originalPayment: { amountKobo: "12345", currency: "NGN" }, refund: { status: "refunded", amountConfirmedKobo: "12345", estimatedArrival: "5–7 working days", request: null },
      deliveryEstimate: "Lagos: 4–5 working days",
      items: [{ name: "Snapshot blouse", sku: "BL-01", size: "M", color: "Blue", quantity: 1, unitPriceKobo: "12345", lineTotalKobo: "12345" }],
    } }),
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { data: {
    reference: "AUR-ABCD1234", createdAt: "2026-12-19T10:00:00.000000Z", orderStatus: "paid", fulfilmentStatus: "processing",
    productTotal: { amountKobo: "12345", currency: "NGN" }, productPayment: { status: "paid" },
    originalPayment: { amountKobo: "12345", currency: "NGN" }, refund: { status: "refunded", amountConfirmedKobo: "12345", estimatedArrival: "5–7 working days", request: null },
    deliveryEstimate: "Lagos: 4–5 working days",
    items: [{ name: "Snapshot blouse", sku: "BL-01", size: "M", color: "Blue", quantity: 1, unitPrice: { amountKobo: "12345", currency: "NGN" }, lineTotal: { amountKobo: "12345", currency: "NGN" } }],
  } });
});

test("customer order BFF fails closed when original payment or refund evidence is missing", async () => {
  const env = environment();
  const result = await handleCustomerOrderRequest(new Request("http://localhost:3000/api/customer/orders/AUR-ABCD1234", boundHeaders(env)), "detail", "AUR-ABCD1234", {
    env,
    fetcher: async () => Response.json({ data: {
      reference: "AUR-ABCD1234", createdAt: "2026-12-19T10:00:00.000000Z", orderStatus: "paid", fulfilmentStatus: "processing",
      productTotal: { amountKobo: "12345", currency: "NGN" }, productPayment: { status: "paid" }, originalPayment: { amountKobo: "12345", currency: "NGN" },
      deliveryEstimate: "Lagos: 4–5 working days", items: [],
    } }),
  });
  assert.equal(result.status, 503, "missing authoritative refund evidence is unavailable and cannot be labeled as no refund");
});

test("order BFF rejects unexpected empty list or detail successes and requires only claims to return 204", async () => {
  const env = environment();
  for (const action of ["list", "detail"] as const) {
    const url = action === "list" ? "http://localhost:3000/api/customer/orders" : "http://localhost:3000/api/customer/orders/AUR-ABCD1234";
    const bound = boundHeaders(env);
    const request = new Request(url, bound);
    const result = await handleCustomerOrderRequest(request, action, action === "detail" ? "AUR-ABCD1234" : undefined, { env, fetcher: async () => new Response(null, { status: 204 }) });
    assert.equal(result.status, 503);
  }
});

test("verification keeps bearer and CSRF material in host-only cookies and logout checks CSRF", async () => {
  const env = environment();
  const flowToken = key();
  const attackerSelectedSession = key();
  const issuedSessionBearer = key();
  const flowCookie = `__Secure-customer-auth-flow=${flowToken}`;
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const verifyRequest = new Request("http://localhost:3000/api/customer/auth/verify", {
    method: "POST", headers: { origin: "http://localhost:3000", cookie: `${flowCookie}; __Host-customer-session=${attackerSelectedSession}`, "content-type": "application/json" },
    body: JSON.stringify({ challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", code: "003912" }),
  });
  const verified = await handleCustomerAuth(verifyRequest, "verify", {
    env,
    fetcher: async (_input, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("x-customer-auth-flow"), flowToken);
      assert.equal(headers.has("authorization"), false, "OTP verification does not forward or upgrade a preexisting session credential");
      return Response.json({ sessionBearer: issuedSessionBearer, csrfToken: key(), expiresAt });
    },
  });
  const verifyPayload = await verified.json();
  const cookies = verified.headers.getSetCookie();
  const verifyCsrfCookie = cookies.find((value) => value.startsWith("__Host-customer-csrf="))!.split(";", 1)[0]!.split("=", 2)[1]!;
  assert.deepEqual(verifyPayload, { authenticated: true, expiresAt, sessionBinding: sessionBinding(verifyCsrfCookie, env) });
  assert.equal("email" in verifyPayload, false, "verification success is distinct from an authenticated session response");
  assert.ok(cookies.some((value) => value.startsWith("__Host-customer-session=") && value.includes("HttpOnly") && value.includes("SameSite=Lax")));
  const csrfCookie = cookies.find((value) => value.startsWith("__Host-customer-csrf="));
  assert.ok(csrfCookie);
  assert.equal(csrfCookie.includes("HttpOnly"), false);
  assert.equal(JSON.stringify(verifyPayload).includes("sessionBearer"), false);

  const csrf = csrfCookie.split(";", 1)[0]!.split("=", 2)[1]!;
  const session = cookies.find((value) => value.startsWith("__Host-customer-session="))!.split(";", 1)[0]!.split("=", 2)[1]!;
  assert.notEqual(session, flowToken, "verification replaces the browser flow credential with a fresh session bearer");
  assert.notEqual(session, attackerSelectedSession, "verification overwrites an attacker-selected cookie with the newly issued session bearer");
  assert.equal(session, issuedSessionBearer);
  assert.notEqual(session, csrf, "the session bearer and readable CSRF token are independent secrets");
  const invalidLogout = new Request("http://localhost:3000/api/customer/auth/session", {
    method: "DELETE", headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-csrf-token": key(), "x-customer-session-binding": sessionBinding(csrf, env) },
  });
  const rejectedLogout = await handleCustomerAuth(invalidLogout, "logout", { env, fetcher: async () => { assert.fail("invalid CSRF must be rejected before reaching the API"); } });
  assert.equal(rejectedLogout.status, 403);

  const logoutRequest = new Request("http://localhost:3000/api/customer/auth/session", {
    method: "DELETE", headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-csrf-token": csrf, "x-customer-session-binding": sessionBinding(csrf, env) },
  });
  const loggedOut = await handleCustomerAuth(logoutRequest, "logout", { env, fetcher: async (_input, init) => {
    assert.equal(String(_input), "http://localhost:4000/v1/customer/session");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${session}`);
    assert.equal(headers.get("x-csrf-token"), csrf);
    return new Response(null, { status: 204 });
  } });
  assert.equal(loggedOut.status, 204);
  assert.equal(loggedOut.headers.getSetCookie().length, 0, "delayed logout responses never clear a newer session cookie");
});

test("session reads use the registered customer session route", async () => {
  const env = environment();
  const session = key();
  const csrf = key();
  const request = new Request("http://localhost:3000/api/customer/auth/session", {
    headers: { cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}` },
  });
  const result = await handleCustomerAuth(request, "session", {
    env,
    fetcher: async (input, init) => {
      assert.equal(String(input), "http://localhost:4000/v1/customer/session");
      assert.equal(init?.method, "GET");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${session}`);
      return Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    },
  });
  assert.equal(result.status, 200);
});

test("customer auth BFF remains unavailable by default and rejects cross-origin mutation", async () => {
  const env = environment();
  env.CUSTOMER_AUTH_ENABLED = "false";
  const request = new Request("http://localhost:3000/api/customer/auth/challenges", { method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: "{}" });
  assert.equal((await handleCustomerAuth(request, "challenge", { env })).status, 503);
  env.CUSTOMER_AUTH_ENABLED = "true";
  const crossOrigin = new Request("http://localhost:3000/api/customer/auth/challenges", { method: "POST", headers: { origin: "https://attacker.test", "content-type": "application/json" }, body: "{}" });
  assert.equal((await handleCustomerAuth(crossOrigin, "challenge", { env })).status, 403);
});

test("production customer-auth transport requires HTTPS even for private Compose origins", async () => {
  const env = { ...environment(), NODE_ENV: "production" } as NodeJS.ProcessEnv;
  env.CUSTOMER_API_ORIGIN = "http://api:4000";
  env.CUSTOMER_AUTH_API_TRANSPORT_VERIFIED = "true";
  env.CUSTOMER_PUBLIC_ORIGIN = "https://shop.example";
  const request = new Request("https://shop.example/api/customer/auth/session", {
    headers: { cookie: `__Host-customer-session=${key()}; __Host-customer-csrf=${key()}`, "cf-connecting-ip": "203.0.113.20" },
  });
  let calledUpstream = false;
  assert.equal((await handleCustomerAuth(request, "session", { env, fetcher: async () => { calledUpstream = true; return Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: new Date(Date.now() + 60_000).toISOString() }); } })).status, 503);
  assert.equal(calledUpstream, false, "private network verification does not authorize cleartext credential forwarding");

  env.CUSTOMER_API_ORIGIN = "https://api.example";
  const secureResult = await handleCustomerAuth(request, "session", { env, fetcher: async (input) => {
    assert.equal(String(input), "https://api.example/v1/customer/session");
    calledUpstream = true;
    return Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  } });
  assert.equal(secureResult.status, 200);
  assert.equal(calledUpstream, true);
});

test("customer logout preserves the session cookie when revocation is unavailable", async () => {
  const env = environment();
  const session = key();
  const csrf = key();
  const request = new Request("http://localhost:3000/api/customer/auth/session", {
    method: "DELETE", headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-csrf-token": csrf, "x-customer-session-binding": sessionBinding(csrf, env) },
  });
  const result = await handleCustomerAuth(request, "logout", { env, fetcher: async () => Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 503 }) });
  assert.equal(result.status, 503);
  assert.equal(result.headers.getSetCookie().some((value) => value.startsWith("__Host-customer-session=")), false,
    "a failed revocation leaves the browser able to retry with the original bearer");
});

test("customer auth BFF bounds streamed JSON before calling the API", async () => {
  const env = environment();
  let calledUpstream = false;
  const largeBody = JSON.stringify({ email: "a".repeat(17_000) });
  const request = new Request("http://localhost:3000/api/customer/auth/challenges", {
    method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: largeBody,
  });
  const result = await handleCustomerAuth(request, "challenge", {
    env,
    fetcher: async () => { calledUpstream = true; return Response.json({}); },
  });
  assert.equal(result.status, 413);
  assert.equal(calledUpstream, false);
});

test("customer auth BFF rejects malformed challenge identifiers before the API lookup", async () => {
  const env = environment();
  const request = new Request("http://localhost:3000/api/customer/auth/verify", {
    method: "POST", headers: { origin: "http://localhost:3000", cookie: `__Secure-customer-auth-flow=${key()}`, "content-type": "application/json" },
    body: JSON.stringify({ challengeId: "------------------------------------", code: "001234" }),
  });
  const result = await handleCustomerAuth(request, "verify", { env, fetcher: async () => { throw new Error("invalid identifiers must not reach the API"); } });
  assert.equal(result.status, 422);
});

test("customer auth BFF rejects malformed challenge identifiers in the API response", async () => {
  const env = environment();
  const request = new Request("http://localhost:3000/api/customer/auth/challenges", {
    method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: JSON.stringify({ email: "buyer@example.test" }),
  });
  const result = await handleCustomerAuth(request, "challenge", {
    env,
    fetcher: async () => Response.json({ accepted: true, challengeId: "------------------------------------", retryAfterSeconds: 60 }, { status: 202 }),
  });
  assert.equal(result.status, 503);
  assert.equal(result.headers.getSetCookie().some((value) => value.startsWith("__Secure-customer-auth-flow=")), false);
});

test("customer auth BFF preserves a bounded API Retry-After header", async () => {
  const env = environment();
  const request = new Request("http://localhost:3000/api/customer/auth/challenges", {
    method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: JSON.stringify({ email: "buyer@example.test" }),
  });
  const result = await handleCustomerAuth(request, "challenge", {
    env,
    fetcher: async () => Response.json({ code: "RATE_LIMITED" }, { status: 429, headers: { "Retry-After": "900" } }),
  });
  assert.equal(result.status, 429);
  assert.equal(result.headers.get("retry-after"), "900");
});

test("customer order claim BFF propagates API rate limiting and Retry-After", async () => {
  const env = environment();
  const session = key();
  const csrf = key();
  const guest = key();
  const request = new Request("http://localhost:3000/api/receipt/AUR-ABCD1234/claim", {
    method: "POST",
    headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}; auray_receipt_AUR-ABCD1234=${guest}`, "x-csrf-token": csrf, "x-customer-session-binding": sessionBinding(csrf, env) },
  });
  const result = await handleCustomerOrderRequest(request, "claim", "AUR-ABCD1234", {
    env,
    fetcher: async () => Response.json({ code: "RATE_LIMITED" }, { status: 429, headers: { "Retry-After": "600" } }),
  });
  assert.equal(result.status, 429);
  assert.equal(result.headers.get("retry-after"), "600");
});

test("customer claim failures remain generic while preserving safe conflict and proof-unavailable states", async () => {
  const env = environment();
  const session = key(); const csrf = key(); const guest = key();
  for (const [upstreamStatus, expectedStatus] of [[404, 404], [409, 409], [422, 422]] as const) {
    const request = new Request("http://localhost:3000/api/receipt/AUR-ABCD1234/claim", {
      method: "POST",
      headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}; auray_receipt_AUR-ABCD1234=${guest}`, "x-csrf-token": csrf, "x-customer-session-binding": sessionBinding(csrf, env) },
    });
    const result = await handleCustomerOrderRequest(request, "claim", "AUR-ABCD1234", {
      env, fetcher: async () => Response.json({ code: "PRIVATE_INTERNAL_DETAIL", message: "identity mismatch" }, { status: upstreamStatus }),
    });
    assert.equal(result.status, expectedStatus);
    const body = await result.text();
    assert.doesNotMatch(body, /PRIVATE_INTERNAL_DETAIL|identity mismatch|buyer@example/);
    if (expectedStatus >= 409) assert.match(body, /CUSTOMER_CLAIM_UNAVAILABLE/);
  }
});
