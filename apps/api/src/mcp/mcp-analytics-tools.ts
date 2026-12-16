import type { McpServer } from "@modelcontextprotocol/server";
import { parseReportingPeriod } from "../analytics/reporting-period.js";
import type { McpScope } from "./mcp-scopes.js";
import { z, type ZodRawShape } from "zod";
import type { McpAnalyticsReadService, McpReadActor } from "./mcp-read-services.js";
import { safeMcpToolFailure } from "./mcp-domain-tools.js";
import { ForbiddenException } from "@nestjs/common";

export type McpIntegrationContext = Readonly<{
  clientId: string;
  integrationId: string;
  scopes: readonly McpScope[];
  requestId: string;
}>;
type InputShape = ZodRawShape;
type AuditRead = (tool: string, context: McpIntegrationContext, outcome: "succeeded" | "denied" | "failed") => Promise<void>;
const MAX_TOOL_RESULT_BYTES = 512_000;

const noArgs: InputShape = {};
const periodArgs: InputShape = {
  period: z.enum(["today", "this_week", "this_month", "last_7_days", "last_30_days"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
};
const trendArgs: InputShape = { ...periodArgs, grain: z.enum(["day", "week", "month"]).optional() };
const rankArgs: InputShape = { ...periodArgs, sort: z.enum(["revenue", "units"]).optional(), limit: z.number().int().min(1).max(10).optional() };
const limitArgs: InputShape = { limit: z.number().int().min(1).max(10).optional() };

function register(
  server: McpServer,
  context: McpIntegrationContext,
  reads: McpAnalyticsReadService,
  audit: AuditRead,
  name: string,
  description: string,
  scope: McpScope,
  inputSchema: InputShape,
  run: (actor: McpReadActor, args: Record<string, unknown>) => Promise<unknown>,
): void {
  if (!context.scopes.includes(scope)) return;
  server.registerTool(name, { description, inputSchema: z.object(inputSchema).strict(), annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }, async (args) => {
    try {
      if (!context.scopes.includes(scope)) throw new Error("NOT_AUTHORIZED");
      const result = await run(context as McpReadActor, args as Record<string, unknown>);
      const text = JSON.stringify(result) ?? "null";
      if (Buffer.byteLength(text, "utf8") > MAX_TOOL_RESULT_BYTES) {
        await audit(name, context, "failed");
        const safe = { code: "OUTPUT_TOO_LARGE", message: "The result exceeds the allowed size. Narrow the request and try again." };
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: safe }) }], structuredContent: { error: safe } };
      }
      await audit(name, context, "succeeded");
      return { content: [{ type: "text" as const, text }], structuredContent: result as Record<string, unknown> };
    } catch (error) {
      const denied = error instanceof ForbiddenException;
      await audit(name, context, denied ? "denied" : "failed");
      const safe = safeMcpToolFailure(error);
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: safe }) }], structuredContent: { error: safe } };
    }
  });
}

export function registerMcpAnalyticsTools(server: McpServer, context: McpIntegrationContext, reads: McpAnalyticsReadService, audit: AuditRead): void {
  const period = (args: Record<string, unknown>) => parseReportingPeriod(args, new Date());
  register(server, context, reads, audit, "get_business_overview", "Read the existing Africa/Lagos business overview and current operations snapshot. Customer cohort metrics are returned only with analytics:customers:read and follow the customer feature gate.", "analytics:read", periodArgs, async (actor, args) => {
    return reads.overview(actor, period(args), new Date());
  });
  register(server, context, reads, audit, "get_sales_trends", "Read bounded financial trend buckets using the existing Africa/Lagos reporting and comparison rules. Customer trends require analytics:customers:read.", "analytics:read", trendArgs, async (actor, args) => {
    return reads.trends(actor, period(args), args.grain, new Date());
  });
  register(server, context, reads, audit, "rank_products", "Read top product and variant sales using the existing ranking, tie-break and exact kobo contracts.", "analytics:read", rankArgs, async (actor, args) => reads.rankProducts(actor, period(args), (args.sort ?? "revenue") as "revenue" | "units", (args.limit ?? 10) as number, new Date()));
  register(server, context, reads, audit, "get_inventory_alerts", "Read the bounded current inventory low-stock and out-of-stock alert snapshot.", "inventory:read", limitArgs, async (actor, args) => reads.inventoryAlerts(actor, (args.limit ?? 10) as number, new Date()));
  register(server, context, reads, audit, "get_current_operations", "Read current fulfilment, payment, refund and payment-review counts. These are current-state counts, independent of reporting periods.", "analytics:read", noArgs, async (actor) => reads.currentOperations(actor, new Date()));
  register(server, context, reads, audit, "get_recent_orders", "Read the latest bounded order references, timestamps, exact product totals and lifecycle states. Customer display names require customers:read and the customer-read feature gate.", "orders:read", limitArgs, async (actor, args) => reads.recentOrders(actor, (args.limit ?? 10) as number, new Date()));
}
