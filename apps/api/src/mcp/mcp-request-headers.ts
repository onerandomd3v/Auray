export const MCP_PROTOCOL_VERSION = "2026-07-28";

type HeaderValue = string | string[] | undefined;
type JsonRpcRequest = { id?: unknown; method?: unknown; params?: unknown };

function decodedHeaderName(value: string): string | null {
  if (value.startsWith("=?base64?") || value.endsWith("?=")) {
    const match = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value);
    if (!match) return null;
    const bytes = Buffer.from(match[1]!, "base64");
    if (bytes.toString("base64") !== match[1]) return null;
    const decoded = bytes.toString("utf8");
    if (!Buffer.from(decoded, "utf8").equals(bytes)) return null;
    return decoded;
  }
  if (!/^[\x20-\x7e\t]*$/.test(value) || value.trim() !== value) return null;
  return value;
}

export function matchesMcpRequestHeaders(
  headers: Record<string, HeaderValue>,
  value: unknown,
): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const message = value as JsonRpcRequest;
  if (typeof message.method !== "string") return false;
  const methodHeader = headers["mcp-method"];
  if (typeof methodHeader !== "string" || methodHeader !== message.method) return false;

  const params = typeof message.params === "object" && message.params !== null && !Array.isArray(message.params)
    ? message.params as Record<string, unknown>
    : {};
  const metadata = typeof params._meta === "object" && params._meta !== null && !Array.isArray(params._meta)
    ? params._meta as Record<string, unknown>
    : {};
  const protocolHeader = headers["mcp-protocol-version"];
  if (protocolHeader !== MCP_PROTOCOL_VERSION || metadata["io.modelcontextprotocol/protocolVersion"] !== protocolHeader) return false;

  const sourceName = message.method === "tools/call" || message.method === "prompts/get"
    ? params.name
    : message.method === "resources/read"
      ? params.uri
      : undefined;
  const nameHeader = headers["mcp-name"];
  if (sourceName === undefined) return nameHeader === undefined;
  if (typeof sourceName !== "string" || typeof nameHeader !== "string") return false;
  const decoded = decodedHeaderName(nameHeader);
  return decoded !== null && decoded === sourceName;
}

export function mcpHeaderMismatchResponse(value: unknown): Record<string, unknown> {
  const id = typeof value === "object" && value !== null && !Array.isArray(value) && "id" in value
    ? (value as { id: unknown }).id
    : null;
  return { jsonrpc: "2.0", id: id ?? null, error: { code: -32020, message: "MCP request headers do not match the JSON-RPC message." } };
}
