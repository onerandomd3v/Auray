import assert from "node:assert/strict";
import test from "node:test";
import { createHmac, randomBytes } from "node:crypto";
import { adminCookieNames, isAllowedAdminApiPath } from "../src/server/admin-bff";
import { createRefundRoute, refundAuditRoute, refundByIdRoute, reconcileRefundRoute, reviewRefundsRoute } from "../src/server/refund-routes";

const token = () => randomBytes(32).toString("base64url");
const key = token();
const proxyKey = token();
const env = {
  NODE_ENV: "production", ADMIN_API_ORIGIN: "https://api.example.test", ADMIN_PUBLIC_ORIGIN: "https://admin.example.test",
  ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true", ADMIN_BFF_KEY_ID: "current", ADMIN_BFF_KEY: key,
  ADMIN_CLIENT_ID_HMAC_KEY: token(), ADMIN_TRUSTED_PROXY_HMAC_KEY: proxyKey,
} as NodeJS.ProcessEnv;
const dependencies = { env };
const paymentAttemptId = "4f19eb47-e960-4af2-8928-6fd2f26b92fd";
const refundId = "ba049ef7-ac71-47a1-bd69-8a859db84f1e";
const session = token();
const csrf = token();

function request(path: string, body: unknown, method = "POST") {
  const address = "203.0.113.12";
  const signature = createHmac("sha256", Buffer.from(proxyKey, "base64url")).update(`auray-admin-proxy-address-v1\0${address}`).digest("base64url");
  return new Request(`https://admin.example.test${path}`, { method, headers: {
    origin: env.ADMIN_PUBLIC_ORIGIN!, "content-type": "application/json", cookie: `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`,
    "x-csrf-token": csrf, "x-auray-client-address": address, "x-auray-client-address-signature": signature,
  }, body: method === "GET" ? undefined : JSON.stringify(body) });
}

test("refund BFF allowlist exposes only existing COD-408 refund operations", () => {
  const cursor = Buffer.from(paymentAttemptId).toString("base64url");
  assert.equal(isAllowedAdminApiPath("/v1/admin/refunds/review"), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/refunds/review?cursor=${cursor}`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/refunds/review/${paymentAttemptId}/history?cursor=${cursor}`), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/refunds/review?cursor=a&url=x"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/refunds"), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/refunds/${refundId}`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/refunds/${refundId}/reconcile`), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/refunds?limit=10"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/refunds/not-a-uuid"), false);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/refunds/${refundId}/delete`), false);
});

test("refund review list forwards only a validated opaque cursor through the owner session", async () => {
  const cursor = Buffer.from(paymentAttemptId).toString("base64url");
  let forwardedUrl = "";
  const response = await reviewRefundsRoute(request(`/api/admin/refunds/review?cursor=${cursor}`, {}, "GET"), {
    ...dependencies,
    fetcher: async (input) => {
      forwardedUrl = String(input);
      return new Response(JSON.stringify({ data: { data: [], nextCursor: null } }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(response.status, 200);
  assert.equal(forwardedUrl, `https://api.example.test/v1/admin/refunds/review?cursor=${cursor}`);
  const invalid = await reviewRefundsRoute(request("/api/admin/refunds/review?limit=999", {}, "GET"), dependencies);
  assert.equal(invalid.status, 400);
});

test("refund audit BFF binds the route to one payment attempt and forwards only one bounded cursor", async () => {
  const cursor = Buffer.from("4f19eb47-e960-4af2-8928-6fd2f26b92fd").toString("base64url");
  let forwarded = "";
  const context = { params: Promise.resolve({ paymentAttemptId }) };
  const response = await refundAuditRoute(request(`/api/admin/refunds/review/${paymentAttemptId}/history?cursor=${cursor}`, {}, "GET"), context, {
    ...dependencies,
    fetcher: async (input) => { forwarded = String(input); return new Response(JSON.stringify({ data: { data: [], nextCursor: null } }), { status: 200 }); },
  });
  assert.equal(response.status, 200);
  assert.equal(forwarded, `https://api.example.test/v1/admin/refunds/review/${paymentAttemptId}/history?cursor=${cursor}`);
  const duplicate = await refundAuditRoute(request(`/api/admin/refunds/review/${paymentAttemptId}/history?cursor=${cursor}&cursor=${cursor}`, {}, "GET"), context, dependencies);
  assert.equal(duplicate.status, 400);
});

test("refund BFF rejects missing explicit confirmation and malformed values before forwarding", async () => {
  let calls = 0;
  const response = await createRefundRoute(request("/api/admin/refunds", { paymentAttemptId, amountKobo: "2500000", idempotencyKey: token(), confirmed: false }), {
    ...dependencies, fetcher: async () => { calls += 1; return new Response("{}", { status: 200 }); },
  });
  assert.equal(response.status, 400);
  assert.equal(calls, 0);
});

test("refund create forwards only confirmed COD-408 fields through the authenticated BFF", async () => {
  const body = { paymentAttemptId, amountKobo: "2500000", idempotencyKey: token(), confirmed: true, reason: "Owner approved", retryOfRefundId: refundId };
  let forwardedUrl = "";
  let forwardedBody = "";
  let forwardedAuthorization = "";
  const response = await createRefundRoute(request("/api/admin/refunds", body), {
    ...dependencies,
    fetcher: async (input, init) => {
      forwardedUrl = String(input); forwardedBody = String(init?.body); forwardedAuthorization = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ data: { id: refundId, status: "pending" } }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(response.status, 200);
  assert.equal(forwardedUrl, "https://api.example.test/v1/admin/refunds");
  assert.deepEqual(JSON.parse(forwardedBody), body);
  assert.equal(forwardedAuthorization, `Bearer ${session}`);
  assert.deepEqual(await response.json(), { data: { id: refundId, status: "pending" } });
});

test("refund status and reconciliation use fixed IDs and the existing COD-408 routes", async () => {
  const urls: string[] = [];
  const fetcher = async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ data: { id: refundId, status: "succeeded" } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const ctx = { params: Promise.resolve({ refundId }) };
  assert.equal((await refundByIdRoute(request(`/api/admin/refunds/${refundId}`, {}, "GET"), ctx, { ...dependencies, fetcher })).status, 200);
  assert.equal((await reconcileRefundRoute(request(`/api/admin/refunds/${refundId}/reconcile`, {}), ctx, { ...dependencies, fetcher })).status, 200);
  assert.deepEqual(urls, [`https://api.example.test/v1/admin/refunds/${refundId}`, `https://api.example.test/v1/admin/refunds/${refundId}/reconcile`]);
});
