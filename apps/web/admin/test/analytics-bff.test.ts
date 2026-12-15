import assert from "node:assert/strict";
import test from "node:test";
import { adminCookieNames, isAllowedAdminApiPath } from "../src/server/admin-bff";
import { analyticsRoute } from "../src/server/analytics-routes";

const csrf="c".repeat(43), session="s".repeat(43);
const env={NODE_ENV:"production" as const,ADMIN_API_ORIGIN:"https://api.test",ADMIN_PUBLIC_ORIGIN:"https://admin.test",ADMIN_API_PRIVATE_NETWORK_VERIFIED:"true",ADMIN_BFF_KEY_ID:"current",ADMIN_BFF_KEY:"c".repeat(43),ADMIN_CLIENT_ID_HMAC_KEY:"s".repeat(43)};
function req(path:string) { return new Request(`https://admin.test/api/admin/analytics/${path}`,{headers:{cookie:`${adminCookieNames.session}=${session}; ${adminCookieNames.csrf}=${csrf}`}}); }

test("analytics BFF allowlist is fixed, bounded, and rejects duplicate or arbitrary query values",()=>{
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview?period=this_month"),true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/trends?from=2026-01-01&to=2026-01-31&grain=day"),true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/products"),false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview?path=/v1/admin/orders"),false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/analytics/overview?period=today&period=this_week"),false);
});

test("analytics BFF rejects malformed filters and forwards only the fixed endpoint",async()=>{
  let target="";
  const deps={env,fetcher:async(input:URL|RequestInfo)=>{target=String(input);return new Response(JSON.stringify({data:{ok:true}}),{status:200});}};
  const bad=await analyticsRoute(req("trends?grain=quarter"),"trends",deps);
  assert.equal(bad.status,422);
  const good=await analyticsRoute(req("inventory?limit=10"),"inventory",deps);
  assert.equal(good.status,200);
  assert.match(target,/\/v1\/admin\/analytics\/inventory\?limit=10$/);
  assert.equal(good.headers.get("cache-control"),"no-store");
});
