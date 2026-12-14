import assert from "node:assert/strict";
import test from "node:test";
import { adminCookieNames, isAllowedAdminApiPath } from "../src/server/admin-bff";
import { correctCustomerAssociationRoute, getCustomerRoute, listCustomersRoute } from "../src/server/customer-routes";

const id = "00000000-0000-4000-8000-000000000001";
const reference = "AUR-ABC123";
const csrf = "c".repeat(43);
const session = "s".repeat(43);
const productionEnv = { NODE_ENV: "production" as const, ADMIN_API_ORIGIN: "https://api.test", ADMIN_PUBLIC_ORIGIN: "https://admin.test", ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true", ADMIN_BFF_KEY_ID: "current", ADMIN_BFF_KEY: "c".repeat(43), ADMIN_CLIENT_ID_HMAC_KEY: "s".repeat(43) };
function ownerRequest(url: string, init?: RequestInit) {
  return new Request(url, { ...init, headers: { cookie: `${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`, origin: "https://admin.test", "x-csrf-token": csrf, ...(init?.headers ?? {}) } });
}
test("customer API paths stay owner scoped and bounded through the BFF allowlist", () => {
  assert.equal(isAllowedAdminApiPath("/v1/admin/customers?page=2&pageSize=25&q=ada"), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/customers/${id}?page=1&pageSize=20`), true);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/orders/${reference}/customer-association/correction`), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/customers?page=0"), false);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/customers/${id}?q=private`), false);
  assert.equal(isAllowedAdminApiPath(`/v1/admin/customers/${id}/merge`), false);
});

test("customer listing preserves bounded query parameters and rejects unknown fields", async () => {
  let called = "";
  const deps = { env: productionEnv, fetcher: async (input: URL | RequestInfo) => { called = String(input); return new Response(JSON.stringify({ data: { data: [], total: 0 } })); } };
  const bad = await listCustomersRoute(ownerRequest("https://admin.test/api/admin/customers?email=private"), deps);
  assert.equal(bad.status, 400);
  const result = await listCustomersRoute(ownerRequest("https://admin.test/api/admin/customers?page=2&pageSize=20&q=ada"), deps);
  assert.equal(result.status, 200);
  assert.match(called, /\/v1\/admin\/customers\?page=2&pageSize=20&q=ada$/);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("customer detail and association correction reject malformed requests before forwarding", async () => {
  let calls = 0;
  const deps = { env: productionEnv, fetcher: async () => { calls += 1; return new Response(JSON.stringify({ data: {} })); } };
  assert.equal((await getCustomerRoute(ownerRequest("https://admin.test/api"), "bad", deps)).status, 404);
  const body = { expectedCustomerId: null, targetCustomerId: id, action: "create_separate_profile", reasonCode: "INCORRECT_ASSOCIATION" };
  const invalid = await correctCustomerAssociationRoute(ownerRequest("https://admin.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), reference, deps);
  assert.equal(invalid.status, 400);
  assert.equal(calls, 0);
});

