import assert from "node:assert/strict";
import test from "node:test";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerMcpAnalyticsTools, type McpIntegrationContext } from "../../src/mcp/mcp-analytics-tools.js";

type Registered = { config: Record<string, unknown>; handler: (args: unknown) => Promise<unknown> };

function fixture(scopes: McpIntegrationContext["scopes"], auditOverride?: (name: string, outcome: string) => Promise<void>) {
  const tools = new Map<string, Registered>();
  const server = { registerTool: (name: string, config: Record<string, unknown>, handler: (args: unknown) => Promise<unknown>) => tools.set(name, { config, handler }) } as unknown as McpServer;
  const calls: string[] = [];
  const reads = {
    overview: async (actor: McpIntegrationContext) => { calls.push("overview"); return { customers: actor.scopes.includes("analytics:customers:read") ? { state: "available", purchasingCustomers: { value: 5 } } : { state: "not_authorized" }, operations: { unfulfilled: 1 } }; },
    trends: async () => { calls.push("trends"); return { customers: { state: "not_authorized" }, buckets: [] }; },
    rankProducts: async () => { calls.push("products"); return { data: [] }; },
    inventoryAlerts: async () => { calls.push("inventory"); return { data: [] }; },
    currentOperations: async () => { calls.push("current-operations"); return { asOf: "2026-01-01T00:00:00.000Z", unfulfilled: 1 }; },
    recentOrders: async () => { calls.push("orders"); return { data: [{ orderReference: "A-1", customerDetails: { state: "not_authorized" } }] }; },
  };
  const context: McpIntegrationContext = { clientId: "client", integrationId: "integration", scopes, requestId: "correlation-123" };
  const audit: Array<[string, string]> = [];
  registerMcpAnalyticsTools(server, context, reads as never, async (name, _actor, outcome) => {
    audit.push([name, outcome]);
    await auditOverride?.(name, outcome);
  });
  return { tools, calls, audit };
}

test("analytics tool discovery is scoped per capability", () => {
  const result = fixture(["analytics:read"]);
  assert.deepEqual([...result.tools.keys()], ["get_business_overview", "get_sales_trends", "rank_products", "get_current_operations"]);
  assert.equal(fixture(["orders:read"]).tools.has("get_recent_orders"), true);
  assert.equal(fixture(["catalogue:read"]).tools.size, 0);
});

test("analytics tool schemas reject unknown properties", () => {
  const { tools } = fixture(["analytics:read"]);
  const schema = tools.get("get_business_overview")?.config.inputSchema as { safeParse(value: unknown): { success: boolean } };
  assert.equal(schema.safeParse({ period: "last_7_days" }).success, true);
  assert.equal(schema.safeParse({ period: "last_7_days", unexpected: true }).success, false);
});

test("semantic analytics validation failures return invalid argument errors", async () => {
  const result = fixture(["analytics:read"]);
  const response = await result.tools.get("get_business_overview")?.handler({ period: "today", from: "2026-12-01", to: "2026-12-02" }) as { isError?: boolean; structuredContent?: { error?: { code?: string } } };
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent?.error?.code, "INVALID_ARGUMENT");
});

test("overview and recent-order projections withhold customer identity and audit safe outcomes", async () => {
  const overview = fixture(["analytics:read"]);
  const overviewResult = await overview.tools.get("get_business_overview")?.handler({});
  assert.deepEqual(overviewResult, { content: [{ type: "text", text: JSON.stringify({ customers: { state: "not_authorized" }, operations: { unfulfilled: 1 } }) }], structuredContent: { customers: { state: "not_authorized" }, operations: { unfulfilled: 1 } } });
  const recent = fixture(["orders:read"]);
  const result = await recent.tools.get("get_recent_orders")?.handler({ limit: 1 }) as { structuredContent: { data: Array<Record<string, unknown>> } };
  assert.equal(result.structuredContent.data[0]?.customerName, undefined);
  assert.deepEqual(result.structuredContent.data[0]?.customerDetails, { state: "not_authorized" });
  assert.deepEqual(recent.audit, [["get_recent_orders", "succeeded"]]);
});

test("analytics rejects a result whose complete serialized envelope exceeds 512 KB", async () => {
  const tools = new Map<string, Registered>();
  const server = { registerTool: (name: string, config: Record<string, unknown>, handler: (args: unknown) => Promise<unknown>) => tools.set(name, { config, handler }) } as unknown as McpServer;
  const audit: string[] = [];
  const reads = { overview: async () => ({ largeText: "x".repeat(300_000) }) };
  const context: McpIntegrationContext = { clientId: "client", integrationId: "integration", scopes: ["analytics:read"], requestId: "correlation-123" };
  registerMcpAnalyticsTools(server, context, reads as never, async (_name, _actor, outcome) => { audit.push(outcome); });

  const response = await tools.get("get_business_overview")?.handler({}) as { isError?: boolean; content: Array<{ text: string }>; structuredContent: { error?: { code?: string } } };
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent.error?.code, "OUTPUT_TOO_LARGE");
  assert.deepEqual(audit, ["failed"]);
});

test("analytics audit rejection fails closed without exposing persistence details", async () => {
  const result = fixture(["analytics:read"], async () => { throw new Error("secret audit table and role detail"); });
  const response = await result.tools.get("get_business_overview")?.handler({}) as { isError?: boolean; content: Array<{ text: string }>; structuredContent: { error?: { code?: string } } };
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent.error?.code, "TEMPORARY_UNAVAILABLE");
  assert.doesNotMatch(response.content[0]?.text ?? "", /secret audit table and role detail/);
});
