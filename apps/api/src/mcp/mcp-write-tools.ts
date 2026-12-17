import type { McpServer } from "@modelcontextprotocol/server";
import { ForbiddenException } from "@nestjs/common";
import { z } from "zod";
import type { McpIntegrationContext } from "./mcp-analytics-tools.js";
import { MCP_WRITE_CAPABILITIES, MCP_WRITE_SCHEMAS, type McpWriteCapability } from "./mcp-write-capabilities.js";
import { executeAuditedMcpRead, type McpReadAudit } from "./mcp-tool-results.js";
import { McpWriteExecutionCoordinator } from "./mcp-write-execution-coordinator.js";
import { safeMcpToolFailure } from "./mcp-domain-tools.js";

type Audit = McpReadAudit;
const idempotencySchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
const actionIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const BLOCKED_CAPABILITIES = new Set<McpWriteCapability>(["initiate_refund"]);

export function enabledMcpWriteCapabilities(): McpWriteCapability[] {
  if (process.env.MCP_EXTERNAL_WRITES_ENABLED !== "true") return [];
  const configured = new Set((process.env.MCP_WRITE_CAPABILITIES ?? "").split(",").map((value) => value.trim()).filter(Boolean));
  return (Object.keys(MCP_WRITE_CAPABILITIES) as McpWriteCapability[]).filter((capability) =>
    MCP_WRITE_CAPABILITIES[capability].externallyExecutable && configured.has(capability) && !BLOCKED_CAPABILITIES.has(capability));
}

function registerWrite(server: McpServer, context: McpIntegrationContext, coordinator: McpWriteExecutionCoordinator, audit: Audit, capability: McpWriteCapability): void {
  const required = MCP_WRITE_CAPABILITIES[capability].requiredScopes;
  if (!required.every((scope) => context.scopes.includes(scope))) return;
  const inputSchema = z.object({ idempotencyKey: idempotencySchema, arguments: MCP_WRITE_SCHEMAS[capability] }).strict();
  server.registerTool(capability, {
    description: `Submit ${capability} through Auray's durable action coordinator. Sensitive changes return an immutable proposal. Explicitly delegated integrations may execute eligible proposals using execute_approved_action after the client-mediated confirmation flow. Auray does not independently verify that a human clicked. Routine changes execute only with current scopes, expected-state checks and idempotency.`,
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async (args) => executeAuditedMcpRead(capability, context, audit, async () => {
    if (!required.every((scope) => context.scopes.includes(scope))) throw new ForbiddenException();
    return coordinator.submit(context, capability, args.arguments, args.idempotencyKey);
  }, safeMcpToolFailure, (error) => error instanceof ForbiddenException));
}

export function registerMcpWriteTools(server: McpServer, context: McpIntegrationContext, coordinator: McpWriteExecutionCoordinator, audit: Audit): void {
  if (!context.writeEnabled) return;
  const enabled = enabledMcpWriteCapabilities();
  for (const capability of enabled) registerWrite(server, context, coordinator, audit, capability);
  const hasWriteScope = (Object.keys(MCP_WRITE_CAPABILITIES) as McpWriteCapability[]).some((capability) =>
    MCP_WRITE_CAPABILITIES[capability].requiredScopes.every((scope) => context.scopes.includes(scope)));
  if (!hasWriteScope || enabled.length === 0) return;
  server.registerTool("execute_approved_action", {
    description: "Execute one stored owner-approved or explicitly delegated eligible proposal using its action ID only. Checks the original grant, scopes, exact token and current state. Never accepts replacement mutation arguments. A delegated call is not independent proof of human confirmation.",
    inputSchema: z.object({ actionId: actionIdSchema }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async (args) => executeAuditedMcpRead("execute_approved_action", context, audit, async () =>
    coordinator.executeApprovedAction(context, String(args.actionId)), safeMcpToolFailure, (error) => error instanceof ForbiddenException));
  if (context.scopes.includes("actions:delegate")) server.registerTool("reject_action", {
    description: "Reject a pending proposal belonging to this authorized integration using its action ID only. The audit records an integration-requested rejection, not independently verified owner approval.",
    inputSchema: z.object({ actionId: actionIdSchema }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args) => executeAuditedMcpRead("reject_action", context, audit, async () =>
    coordinator.rejectAction(context, String(args.actionId)), safeMcpToolFailure, (error) => error instanceof ForbiddenException));
}

