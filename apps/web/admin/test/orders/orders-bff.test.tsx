import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { adminCookieNames } from "../../src/server/admin-bff";
import { isAllowedAdminApiPath } from "../../src/server/admin-bff";
import { fulfilmentQueueRoute, getOrderRoute, listOrdersRoute } from "../../src/server/order-routes";

const token = () => randomBytes(32).toString("base64url");
const apiKey = token();
const env = {
  NODE_ENV: "production", ADMIN_API_ORIGIN: "https://api.example.test", ADMIN_PUBLIC_ORIGIN: "https://admin.example.test",
  ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true", ADMIN_BFF_KEY_ID: "current", ADMIN_BFF_KEY: apiKey,
  ADMIN_CLIENT_ID_HMAC_KEY: token(),
} as NodeJS.ProcessEnv;

function request(path: string, cookies = `${adminCookieNames.session}=${token()}; ${adminCookieNames.csrf}=${token()}`) {
  return new Request(`https://admin.example.test${path}`, { method: "GET", headers: { cookie: cookies } });
}

function response(payload: unknown, status = 200) { return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } }); }

test("orders BFF lists through the authenticated owner session and forwards only supported filters", async () => {
  let upstreamUrl: URL | undefined;
  let upstreamHeaders: Headers | undefined;
  const result = await listOrdersRoute(request("/api/admin/orders?page=2&pageSize=10&q=ARY&orderStatus=confirmed&productPaymentStatus=paid"), {
    env,
    fetcher: async (input, init) => { upstreamUrl = new URL(String(input)); upstreamHeaders = new Headers(init?.headers); return response({ data: { data: [], total: 0 } }); },
  });
  assert.equal(result.status, 200);
  assert.equal(upstreamUrl?.pathname, "/v1/admin/orders");
  assert.equal(upstreamUrl?.searchParams.get("page"), "2");
  assert.equal(upstreamUrl?.searchParams.get("productPaymentStatus"), "paid");
  assert.equal(upstreamHeaders?.has("authorization"), true);
  assert.equal(upstreamHeaders?.has("x-auray-bff-key"), true);
  assert.equal((await result.json() as { data: { total: number } }).data.total, 0);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("fulfilment queue BFF forwards only bounded lifecycle filters through the owner session", async () => {
  let upstreamUrl: URL | undefined;
  const result = await fulfilmentQueueRoute(request("/api/admin/orders/fulfilment-queue?status=processing&page=2&pageSize=20"), {
    env,
    fetcher: async (input) => { upstreamUrl = new URL(String(input)); return response({ data: { data: [], total: 0, counts: { processing: 0 } } }); },
  });
  assert.equal(result.status, 200);
  assert.equal(upstreamUrl?.pathname, "/v1/admin/orders/fulfilment-queue");
  assert.equal(upstreamUrl?.searchParams.get("status"), "processing");
  assert.equal(upstreamUrl?.searchParams.get("pageSize"), "20");
  assert.equal((await result.json() as { data: { total: number } }).data.total, 0);
});

test("fulfilment queue BFF omits the query separator when no filters are supplied", async () => {
  let upstreamUrl = "";
  const result = await fulfilmentQueueRoute(request("/api/admin/orders/fulfilment-queue"), {
    env,
    fetcher: async (input) => {
      upstreamUrl = String(input);
      return response({ data: { data: [], total: 0, counts: { unfulfilled: 0 } } });
    },
  });
  assert.equal(result.status, 200);
  assert.equal(upstreamUrl, "https://api.example.test/v1/admin/orders/fulfilment-queue");
});

test("orders BFF rejects unknown, duplicate, and unsafe references before upstream calls", async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; return response({}); };
  assert.equal((await listOrdersRoute(request("/api/admin/orders?customerPhone=%2B2348012345678"), { env, fetcher })).status, 400);
  assert.equal((await listOrdersRoute(request("/api/admin/orders?page=1&page=2"), { env, fetcher })).status, 404);
  assert.equal((await getOrderRoute(request("/api/admin/orders/ARY"), "../secret", { env, fetcher })).status, 400);
  assert.equal(isAllowedAdminApiPath("/v1/admin/orders/ARY-2026-00001/guest-access/reissue"), false,
    "the BFF does not expose the disabled recovery route");
  assert.equal(calls, 0);
});

test("expired owner sessions and upstream failures stay sanitized", async () => {
  let calls = 0;
  const expired = await getOrderRoute(request("/api/admin/orders/ARY-2026-00001"), "ARY-2026-00001", { env, fetcher: async () => { calls += 1; return response({ error: { code: "OWNER_SESSION_REQUIRED" } }, 401); } });
  assert.equal(expired.status, 401);
  assert.equal((await expired.text()).includes("providerReference"), false);
  assert.equal(calls, 1);
  const unavailable = await listOrdersRoute(request("/api/admin/orders"), { env, fetcher: async () => { throw new Error("api secret"); } });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.text()).includes("api secret"), false);
});
