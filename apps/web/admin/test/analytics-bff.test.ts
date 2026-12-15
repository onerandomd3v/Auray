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
