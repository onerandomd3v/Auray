import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { handleCustomerAuth } from "../src/server/customer-auth-bff.js";

const key = () => randomBytes(32).toString("base64url");
const environment = () => ({
  NODE_ENV: "test",
  CUSTOMER_AUTH_ENABLED: "true",
  CUSTOMER_API_ORIGIN: "http://localhost:4000",
  CUSTOMER_PUBLIC_ORIGIN: "http://localhost:3000",
  CUSTOMER_AUTH_BFF_KEY_ID: "current",
  CUSTOMER_AUTH_BFF_KEY: key(),
  CUSTOMER_CLIENT_IP_HMAC_KEY: key(),
}) as NodeJS.ProcessEnv;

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
  assert.deepEqual(verifyPayload, { authenticated: true, expiresAt });
  const cookies = verified.headers.getSetCookie();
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
    method: "DELETE", headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-csrf-token": key() },
  });
  const rejectedLogout = await handleCustomerAuth(invalidLogout, "logout", { env, fetcher: async () => { assert.fail("invalid CSRF must be rejected before reaching the API"); } });
  assert.equal(rejectedLogout.status, 403);

  const logoutRequest = new Request("http://localhost:3000/api/customer/auth/session", {
    method: "DELETE", headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-csrf-token": csrf },
  });
  const loggedOut = await handleCustomerAuth(logoutRequest, "logout", { env, fetcher: async (_input, init) => {
    assert.equal(String(_input), "http://localhost:4000/v1/customer/session");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${session}`);
    assert.equal(headers.get("x-csrf-token"), csrf);
    return new Response(null, { status: 204 });
  } });
  assert.equal(loggedOut.status, 204);
  assert.equal(loggedOut.headers.getSetCookie().filter((value) => /Max-Age=0/.test(value)).length, 2);
});

test("session reads use the registered customer session route", async () => {
  const env = environment();
  const session = key();
  const request = new Request("http://localhost:3000/api/customer/auth/session", {
    headers: { cookie: `__Host-customer-session=${session}` },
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
    headers: { cookie: `__Host-customer-session=${key()}`, "cf-connecting-ip": "203.0.113.20" },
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
    method: "DELETE", headers: { origin: "http://localhost:3000", cookie: `__Host-customer-session=${session}; __Host-customer-csrf=${csrf}`, "x-csrf-token": csrf },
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
