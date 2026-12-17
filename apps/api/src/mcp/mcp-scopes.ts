export const MCP_SCOPES = [
  "mcp:diagnostic",
  "analytics:read",
  "analytics:customers:read",
  "catalogue:read",
  "catalogue:write",
  "inventory:read",
  "inventory:adjust",
  "orders:read",
  "fulfilment:read",
  "fulfilment:write",
  "delivery:read",
  "delivery:write",
  "customers:read",
  "customers:financial:read",
  "actions:status",
  "customers:correct",
  "refunds:read",
  "refunds:initiate",
  "settings:read",
  "settings:write",
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

export const MCP_CONSENT_SCOPES: readonly McpScope[] = [
  "mcp:diagnostic", "analytics:read", "analytics:customers:read", "catalogue:read", "inventory:read",
  "orders:read", "fulfilment:read", "delivery:read", "customers:read", "customers:financial:read", "refunds:read", "settings:read", "actions:status",
];

export function hasDiagnosticScope(scopes: readonly string[]): boolean {
  return scopes.includes("mcp:diagnostic");
}

export function parseMcpScopes(value: unknown): McpScope[] | null {
  if (!Array.isArray(value) || value.length > MCP_SCOPES.length) return null;
  const scopes = value.filter((entry): entry is McpScope =>
    typeof entry === "string" && (MCP_SCOPES as readonly string[]).includes(entry),
  );
  if (scopes.length !== value.length || new Set(scopes).size !== scopes.length) return null;
  return scopes;
}

export function parseMcpScopeString(value: unknown): McpScope[] | null {
  if (typeof value !== "string") return null;
  const parts = value.trim().split(/\s+/).filter(Boolean);
  return parseMcpScopes(parts);
}
