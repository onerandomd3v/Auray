import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedAdminApiPath } from "../../src/server/admin-bff";

test("Admin BFF exposes only fixed MCP owner-management routes", () => {
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/state"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/integrations"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/interactions/abcdefghijklmnop"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/integrations/123e4567-e89b-12d3-a456-426614174000/scopes"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/writes"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/actions"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/actions/activity"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/actions/123e4567-e89b-12d3-a456-426614174000"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/actions/123e4567-e89b-12d3-a456-426614174000/decision"), true);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/state?url=https://evil.test"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/interactions/short"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/integrations/../../orders"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/actions/../../orders"), false);
  assert.equal(isAllowedAdminApiPath("/v1/admin/mcp/arbitrary"), false);
});
