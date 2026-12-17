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

export const MCP_SCOPE_DESCRIPTIONS: Readonly<Record<McpScope, string>> = {
  "mcp:diagnostic": "Check that the authorized MCP transport is responding. No business data.",
  "analytics:read": "Read bounded business metrics, trends, rankings and current operations.",
  "analytics:customers:read": "Read customer analytics when the customer-read feature gate is enabled.",
  "catalogue:read": "Read bounded product, category, variant and stored image metadata. Stock quantities require inventory:read.",
  "catalogue:write": "Use deployment-allowlisted catalogue changes while external writes and owner gates are enabled. Sensitive operations require explicit owner approval and current state checks.",
  "inventory:read": "Read inventory quantities and alerts. Required together with inventory:adjust for stock changes.",
  "inventory:adjust": "Propose allowlisted stock adjustments. Must be granted with inventory:read. Every adjustment requires explicit owner approval and current revision checks.",
  "orders:read": "Search and read bounded order summaries. Customer fields require customers:read and the customer-read feature gate.",
  "fulfilment:read": "Read bounded fulfilment status and eligible queues.",
  "fulfilment:write": "Propose allowlisted fulfilment transitions. Each transition requires explicit owner approval and current order-state checks.",
  "delivery:read": "Read bounded delivery quote and payment state. Free-form notes are omitted.",
  "delivery:write": "Propose allowlisted delivery quotes and delivery-payment records. Each change requires explicit owner approval. Delivery payment remains separate from product payment.",
  "customers:read": "Read minimized customer records when the customer-read feature gate is enabled.",
  "customers:financial:read": "Read customer financial history. Also requires customers:read and the customer-read feature gate.",
  "actions:status": "Read this integration and OAuth client's own action status and authorized safe results. This permission never executes or retries actions.",
  "customers:correct": "Propose allowlisted order/customer association corrections. Each correction requires fresh owner approval and current association checks.",
  "refunds:read": "Read bounded refund review status and allowlisted history. Provider evidence is omitted.",
  "refunds:initiate": "Unavailable. Refund initiation remains blocked pending approved financial policy and provider-intent safeguards.",
  "settings:read": "Read public, allowlisted business contact settings.",
  "settings:write": "Propose allowlisted public business-setting changes. Each change requires explicit owner approval and a current version check.",
};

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
