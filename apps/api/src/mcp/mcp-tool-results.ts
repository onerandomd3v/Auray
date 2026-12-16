import type { McpReadActor } from "./mcp-read-services.js";

export const MCP_MAX_TOOL_RESULT_BYTES = 512_000;

export type McpReadOutcome = "succeeded" | "denied" | "failed";
export type McpReadAudit = (tool: string, actor: McpReadActor, outcome: McpReadOutcome) => Promise<void>;
export type McpToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
};

const temporaryUnavailable = {
  code: "TEMPORARY_UNAVAILABLE",
  message: "The request could not be completed.",
};
const outputTooLarge = {
  code: "OUTPUT_TOO_LARGE",
  message: "The result exceeds the allowed size. Narrow the request and try again.",
};

function resultEnvelope(value: unknown, isError = false): McpToolResult {
  const text = JSON.stringify(value) ?? "null";
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text", text }],
    structuredContent: value as Record<string, unknown>,
  };
}

function errorEnvelope(error: { code: string; message: string }): McpToolResult {
  return resultEnvelope({ error }, true);
}

function isWithinToolResultLimit(result: McpToolResult): boolean {
  return Buffer.byteLength(JSON.stringify(result), "utf8") <= MCP_MAX_TOOL_RESULT_BYTES;
}

export async function executeAuditedMcpRead(
  tool: string,
  actor: McpReadActor,
  audit: McpReadAudit,
  run: () => Promise<unknown>,
  safeFailure: (error: unknown) => { code: string; message: string },
  isDenied: (error: unknown) => boolean,
): Promise<McpToolResult> {
  try {
    const value = await run();
    const result = resultEnvelope(value);
    if (!isWithinToolResultLimit(result)) {
      try {
        await audit(tool, actor, "failed");
      } catch {
        return errorEnvelope(temporaryUnavailable);
      }
      return errorEnvelope(outputTooLarge);
    }
    try {
      await audit(tool, actor, "succeeded");
    } catch {
      return errorEnvelope(temporaryUnavailable);
    }
    return result;
  } catch (error) {
    try {
      await audit(tool, actor, isDenied(error) ? "denied" : "failed");
    } catch {
      return errorEnvelope(temporaryUnavailable);
    }
    return errorEnvelope(safeFailure(error));
  }
}
