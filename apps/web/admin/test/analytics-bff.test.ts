import assert from "node:assert/strict";
import test from "node:test";
import { analyticsRoute } from "../src/server/analytics-routes";
import { isAllowedAdminApiPath } from "../src/server/admin-bff";

test("BFF allows only the fixed analytics API routes and endpoint query keys", () => {
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview?period=last_30_days"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/trends?from=2024-02-29&to=2024-03-01&grain=day"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/inventory?limit=10"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/recent-orders"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview?period=today&period=this_week"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview?url=https://evil.test"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview/anything"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/inventory?limit=11"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview?from=2024-02-30&to=2024-03-01"), false);
});

test("analytics BFF rejects invalid, conflicting, duplicate, and unbounded filters without forwarding", async () => {
  for (const url of [
    "http://admin.test/api/admin/analytics/overview?period=unknown",
    "http://admin.test/api/admin/analytics/overview?period=today&from=2024-01-01&to=2024-01-02",
    "http://admin.test/api/admin/analytics/trends?from=2024-01-01&to=2024-01-03&grain=hour",
    "http://admin.test/api/admin/analytics/inventory?limit=0",
    "http://admin.test/api/admin/analytics/overview?period=today&period=this_week",
  ]) {
    const response = await analyticsRoute(new Request(url), new URL(url).pathname.split("/").at(-1) as "overview" | "trends" | "inventory" | "recent-orders");
    assert.equal(response.status, 422);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(await response.json(), { error: { code: "VALIDATION_FAILED", message: "The analytics query is invalid." } });
  }
});

test("analytics BFF requires the owner session and keeps upstream failures safe and uncached", async () => {
  const env = {
    NODE_ENV: "test", ADMIN_API_ORIGIN: "http://api.test", ADMIN_PUBLIC_ORIGIN: "http://admin.test",
    ADMIN_BFF_KEY_ID: "current", ADMIN_BFF_KEY: "A".repeat(43), ADMIN_CLIENT_ID_HMAC_KEY: "A".repeat(43),
  } as NodeJS.ProcessEnv;
  const unauthenticated = await analyticsRoute(new Request("http://admin.test/api/admin/analytics/overview"), "overview", { env });
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(await unauthenticated.json(), { error: { code: "OWNER_SESSION_REQUIRED", message: "Sign in again to continue." } });
  assert.equal(unauthenticated.headers.get("cache-control"), "no-store");
  assert.equal(unauthenticated.headers.get("referrer-policy"), "no-referrer");

  let fetchOptions: RequestInit | undefined;
  const failedUpstream = await analyticsRoute(new Request("http://admin.test/api/admin/analytics/overview", {
    headers: { cookie: "__Host-auray-admin=" + "A".repeat(43) },
  }), "overview", {
    env,
    fetcher: async (_input, init) => {
      fetchOptions = init;
      return new Response(JSON.stringify({ error: { code: "DATABASE_FAILURE", message: "secret SQL and connection details", query: "private" } }), {
        status: 500, headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(failedUpstream.status, 500);
  assert.deepEqual(await failedUpstream.json(), { error: { code: "DATABASE_FAILURE", message: "The owner service is temporarily unavailable." } });
  assert.equal(failedUpstream.headers.get("cache-control"), "no-store");
  assert.equal(failedUpstream.headers.get("referrer-policy"), "no-referrer");
  assert.equal(fetchOptions?.cache, "no-store");
  assert.equal(fetchOptions?.redirect, "manual");
  assert.ok(fetchOptions?.signal instanceof AbortSignal);
});
