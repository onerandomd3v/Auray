import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler, type NodeMcpRequestHandler } from "@modelcontextprotocol/node";
import Provider, { errors as OidcErrors } from "oidc-provider";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AdminAuthService, type AuthRequest } from "../admin-auth/admin-auth.service.js";
import { loadMcpRouteConfiguration } from "../runtime-config.js";
import { MCP_CONSENT_SCOPES, MCP_MUTATION_SCOPES, MCP_SCOPES, MCP_SCOPE_DESCRIPTIONS, parseMcpScopes, parseMcpScopeString, type McpScope } from "./mcp-scopes.js";
import { McpPersistenceService } from "./mcp-persistence.service.js";
import { MCP_PROTOCOL_VERSION, matchesMcpRequestHeaders, mcpHeaderMismatchResponse } from "./mcp-request-headers.js";
import { registerMcpAnalyticsTools, type McpIntegrationContext } from "./mcp-analytics-tools.js";
import { McpAnalyticsReadService, McpCatalogueReadService, McpCustomerReadService, McpOrderReadService, McpRefundSettingsReadService } from "./mcp-read-services.js";
import { registerMcpDomainTools } from "./mcp-domain-tools.js";
import { McpWriteExecutionCoordinator } from "./mcp-write-execution-coordinator.js";
import { enabledMcpWriteCapabilities, registerMcpWriteTools } from "./mcp-write-tools.js";
import { MCP_WRITE_CAPABILITIES } from "./mcp-write-capabilities.js";
import { oidcRecordLookupKey } from "./postgres-oidc-adapter.js";

const PROTOCOL_VERSION = MCP_PROTOCOL_VERSION;
const MAX_REQUEST_BYTES = 1_048_576;
const MAX_CONCURRENT_REQUESTS = 20;
const MAX_REQUESTS_PER_INTEGRATION_PER_MINUTE = 60;
const ACCESS_TOKEN_SECONDS = 300;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;

type OwnerRequest = AuthRequest & { headers: Record<string, string | string[] | undefined> };
type HttpRequest = IncomingMessage & { path?: string; originalUrl?: string; aurayCorrelationId?: string; aurayMcp?: { clientId: string; integrationId: string; scopes: McpScope[]; requestId: string; writeEnabled?: boolean; accessTokenRecordId: string; providerGrantId: string; providerGrantRecordId: string; resourceAudience: string } };
type HttpResponse = ServerResponse & { status(code: number): HttpResponse; json(body: unknown): HttpResponse; headersSent: boolean };
type HttpMiddleware = (request: HttpRequest, response: HttpResponse, next: (error?: unknown) => void) => void;
export type McpHttpApp = { get(path: string, handler: (request: HttpRequest, response: HttpResponse) => void): void; use(path: string, handler: HttpMiddleware): void };
type McpBodyRead = { kind: "ok"; body: unknown } | { kind: "too_large" } | { kind: "invalid_json" };
type InteractionRecord = {
  uid: string; exp: number; params: Record<string, unknown>; prompt: { name: string; details?: Record<string, unknown> };
  session?: { accountId?: string } | null; grantId?: string; lastSubmission?: Record<string, unknown>; returnTo: string;
  result?: Record<string, unknown>;
  getValueAndPayload(): Promise<{ value: string; payload: Record<string, unknown> }>;
  save(ttl?: number): Promise<string>;
};

function parseJwks(value: string | undefined): { keys: Array<Record<string, unknown>> } | undefined {
  if (!value) return undefined;
  try {
    const jwks = JSON.parse(value) as { keys?: unknown };
    if (!Array.isArray(jwks.keys) || jwks.keys.length < 1 || jwks.keys.length > 3) throw new Error();
    for (const key of jwks.keys) {
      if (typeof key !== "object" || key === null || typeof (key as Record<string, unknown>).kid !== "string") throw new Error();
      const candidate = key as Record<string, unknown>;
      if (candidate.kty === "RSA" && (typeof candidate.d !== "string" || typeof candidate.n !== "string" || typeof candidate.e !== "string")) throw new Error();
      if (candidate.kty === "EC" && (typeof candidate.d !== "string" || typeof candidate.x !== "string" || typeof candidate.y !== "string")) throw new Error();
      if (!new Set(["RSA", "EC", "OKP"]).has(String(candidate.kty))) throw new Error();
    }
    return jwks as { keys: Array<Record<string, unknown>> };
  } catch {
    throw new ServiceUnavailableException("MCP_OAUTH_JWKS must be valid private JWK key material.");
  }
}

function parseCookieKeys(value: string | undefined): string[] {
  const keys = (value ?? "").split(",").map((key) => key.trim()).filter(Boolean);
  if (keys.length < 1 || keys.length > 2 || keys.some((key) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return true;
    const decoded = Buffer.from(key, "base64url");
    return decoded.length !== 32 || decoded.toString("base64url") !== key;
  })) return [];
  return keys;
}

async function readMcpJsonBody(request: IncomingMessage): Promise<McpBodyRead> {
  const chunks: Buffer[] = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_REQUEST_BYTES) tooLarge = true;
    else if (!tooLarge) chunks.push(bytes);
  }
  if (tooLarge) return { kind: "too_large" };
  try {
    return { kind: "ok", body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
  } catch {
    return { kind: "invalid_json" };
  }
}

function validateRedirect(applicationType: "web" | "native", value: string): string {
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new BadRequestException({ code: "MCP_REDIRECT_INVALID" }); }
  if (parsed.href !== value || parsed.username || parsed.password || parsed.hash || !parsed.pathname.startsWith("/")) throw new BadRequestException({ code: "MCP_REDIRECT_INVALID" });
  if (applicationType === "web") {
    if (parsed.protocol !== "https:") throw new BadRequestException({ code: "MCP_REDIRECT_HTTPS_REQUIRED" });
  } else if (parsed.protocol === "http:") {
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "[::1]") throw new BadRequestException({ code: "MCP_NATIVE_LOOPBACK_IP_REQUIRED" });
  } else if (["http:", "https:", "com:", "javascript:", "data:"].includes(parsed.protocol)) {
    throw new BadRequestException({ code: "MCP_NATIVE_REDIRECT_INVALID" });
  }
  return parsed.href;
}

function safeInteraction(interaction: InteractionRecord, clientName: string, availableScopes: string[], scopeDescriptions: Readonly<Record<McpScope, string>>): Record<string, unknown> {
  const requested = parseMcpScopeString(interaction.params.scope);
  if (!requested || requested.length === 0) throw new BadRequestException({ code: "MCP_SCOPE_INVALID" });
  return {
    interactionId: interaction.uid,
    clientName,
    requestedScopes: requested,
    availableScopes: availableScopes.filter((scope) => requested.includes(scope as McpScope)),
    scopeDescriptions,
    needsOwnerLogin: interaction.session?.accountId !== "1",
    expiresAt: new Date(interaction.exp * 1000).toISOString(),
  };
}

@Injectable()
export class McpService {
  private provider?: Provider;
  private activeRequests = 0;
  private readonly requestBuckets = new Map<string, { startedAt: number; count: number }>();
  private readonly routeConfiguration = loadMcpRouteConfiguration(process.env);
  private readonly issuer = this.routeConfiguration ? new URL(this.routeConfiguration.issuerUri) : null;
  private readonly resource = this.routeConfiguration ? new URL(this.routeConfiguration.resourceUri) : null;
  private readonly adminOrigin = this.routeConfiguration ? new URL(this.routeConfiguration.adminOrigin) : null;
  private readonly deploymentEnabled = this.routeConfiguration !== null;

  constructor(
    @Inject(McpPersistenceService) private readonly persistence: McpPersistenceService,
    @Inject(AdminAuthService) private readonly adminAuth: AdminAuthService,
    @Inject(McpAnalyticsReadService) private readonly analyticsReads: McpAnalyticsReadService,
    @Inject(McpCatalogueReadService) private readonly catalogueReads: McpCatalogueReadService,
    @Inject(McpOrderReadService) private readonly orderReads: McpOrderReadService,
    @Inject(McpCustomerReadService) private readonly customerReads: McpCustomerReadService,
    @Inject(McpRefundSettingsReadService) private readonly refundSettingsReads: McpRefundSettingsReadService,
    @Optional() @Inject(McpWriteExecutionCoordinator) private readonly writeCoordinator?: McpWriteExecutionCoordinator,
  ) {
    if (!this.routeConfiguration) return;
    const signingJwks = parseJwks(process.env.MCP_OAUTH_JWKS);
    const cookieKeys = parseCookieKeys(process.env.MCP_COOKIE_KEYS);
    if (!signingJwks || cookieKeys.length === 0 || !this.persistence.hasDatabase()) {
      throw new ServiceUnavailableException("MCP OAuth configuration is incomplete.");
    }
    if (this.issuer && this.resource && this.persistence.hasDatabase() && signingJwks && cookieKeys.length > 0) {
      const configuredResource = this.resource.href;
      try {
        this.provider = new Provider(this.issuer.href, {
        adapter: (model) => this.persistence.oidcAdapter(model),
        jwks: signingJwks,
        pkce: { required: () => true },
        ttl: { AccessToken: ACCESS_TOKEN_SECONDS, RefreshToken: REFRESH_TOKEN_SECONDS },
        issueRefreshToken: () => true,
        rotateRefreshToken: true,
        revokeGrantPolicy: () => true,
        features: {
          devInteractions: { enabled: false },
          clientIdMetadataDocument: { enabled: false },
          registration: { enabled: false },
          resourceIndicators: {
            enabled: true,
            defaultResource: async (_ctx, _client, resources) => {
              if (resources && (resources.length !== 1 || resources[0] !== configuredResource)) {
                throw new OidcErrors.InvalidTarget("Only Auray's configured MCP resource is supported.");
              }
              return configuredResource;
            },
            getResourceServerInfo: async (_ctx, resourceIndicator) => {
              if (resourceIndicator !== configuredResource) throw new OidcErrors.InvalidTarget("Only Auray's configured MCP resource is supported.");
              return {
                audience: configuredResource,
                scope: MCP_SCOPES.join(" "),
                accessTokenFormat: "opaque",
                accessTokenTTL: ACCESS_TOKEN_SECONDS,
              };
            },
          },
        },
        interactions: {
          url: (_ctx, interaction) => this.adminOrigin ? new URL(`/mcp/consent?interaction=${encodeURIComponent(interaction.uid)}`, this.adminOrigin).href : (() => { throw new ServiceUnavailableException("ADMIN_AUTH_ORIGIN is not configured."); })(),
        },
        cookies: { keys: cookieKeys },
        findAccount: async (_ctx, id) => id === "1" ? { accountId: "1", claims: async () => ({ sub: "1" }) } : undefined,
        });
        // Caddy overwrites forwarded host/scheme before requests reach the API.
        (this.provider as Provider & { proxy: boolean }).proxy = true;
      } catch {
        // Provider exceptions may contain private JWKs in their cause; never retain or log them.
        throw new ServiceUnavailableException("MCP OAuth provider initialization failed; verify the configured provider settings.");
      }
      this.provider.on("grant.revoked", (_ctx, grantId) => {
        void this.persistence.revokeProviderGrant(grantId).catch(() => process.stderr.write(`${JSON.stringify({ event: "mcp_provider_grant_revoke_sync_failed" })}\n`));
      });
    }
  }

  mount(app: McpHttpApp): void {
    if (!this.routeConfiguration) return;
    app.get(this.routeConfiguration.resourceMetadataPath, (_request, response) => {
      const metadata = this.resource && this.issuer ? {
        resource: this.resource.href,
        authorization_servers: [this.issuer.href],
        bearer_methods_supported: ["header"],
        scopes_supported: [...MCP_SCOPES],
      } : null;
      if (!metadata) return response.status(404).json({ error: "not_configured" });
      response.setHeader("Cache-Control", "public, max-age=300");
      response.json(metadata);
    });
    if (this.provider && this.issuer) {
      const issuer = this.issuer.href;
      const authorizationServerMetadata = {
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        revocation_endpoint: `${issuer}/token/revocation`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: [...MCP_SCOPES],
      };
      const metadataPath = this.routeConfiguration.issuerMetadataPath;
      app.get(metadataPath, (_request, response) => {
        response.setHeader("Cache-Control", "public, max-age=300");
        response.json(authorizationServerMetadata);
      });
      const callback = this.provider.callback();
      app.use(this.routeConfiguration.issuerPath, (request, response) => {
        if (!this.deploymentEnabled) return response.status(503).json({ error: "mcp_disabled" });
        callback(request, response);
      });
    }
    app.use("/mcp", (request, response) => { void this.handleMcp(request, response); });
  }

  private createMcpServer(context: NonNullable<HttpRequest["aurayMcp"]>): McpServer {
    const server = new McpServer({ name: "auray", version: "1.0.0" });
    if (context.scopes.includes("mcp:diagnostic")) {
      server.registerTool("diagnostic_ping", { description: "Check that the authorized Auray MCP transport is responding.", inputSchema: {} as Record<string, never>, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: "text" as const, text: "Auray MCP is available." }] }));
    }
    registerMcpAnalyticsTools(server, context as McpIntegrationContext, this.analyticsReads, async (tool, actor, outcome) => {
      await this.audit(actor.integrationId, "tool.read", outcome, { tool, clientId: actor.clientId, requestId: actor.requestId });
    });
    registerMcpDomainTools(server, context as McpIntegrationContext, this.catalogueReads, this.orderReads, this.customerReads, this.refundSettingsReads, async (tool, actor, outcome) => {
      await this.audit(actor.integrationId, "tool.read", outcome, { tool, clientId: actor.clientId, requestId: actor.requestId });
    }, (actionId, integrationId, oauthClientId) => this.persistence.actionStatusForClient(actionId, integrationId, oauthClientId));
    if (this.writeCoordinator) registerMcpWriteTools(server, context as McpIntegrationContext, this.writeCoordinator, async (tool, actor, outcome) => {
      await this.audit(actor.integrationId, "tool.write", outcome, { tool, clientId: actor.clientId, requestId: actor.requestId });
    });
    return server;
  }

  private createRequestHandler(context: NonNullable<HttpRequest["aurayMcp"]>): NodeMcpRequestHandler {
    return toNodeHandler(createMcpHandler(() => this.createMcpServer(context)));
  }

  private async handleMcp(request: HttpRequest, response: HttpResponse): Promise<void> {
    const suppliedRequestId = request.aurayCorrelationId ?? request.headers["x-correlation-id"];
    const requestId = typeof suppliedRequestId === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(suppliedRequestId) ? suppliedRequestId : crypto.randomUUID();
    response.setHeader("X-Correlation-ID", requestId);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    if (!this.deploymentEnabled || !this.provider || !this.resource || !this.persistence.hasDatabase() || !process.env.MCP_OAUTH_JWKS || !process.env.MCP_COOKIE_KEYS) {
      response.status(503).json({ error: { code: "MCP_UNAVAILABLE", message: "The MCP service is not configured." } });
      return;
    }
    const pathname = (request.originalUrl ?? request.url ?? "").split("?", 1)[0];
    if (pathname !== "/mcp") {
      response.status(404).json({ error: { code: "MCP_ROUTE_NOT_FOUND", message: "The MCP route was not found." } });
      return;
    }
    const host = request.headers.host;
    if (host !== this.resource.host) {
      response.status(421).json({ error: { code: "HOST_INVALID", message: "The request host is not configured." } });
      return;
    }
    const origin = request.headers.origin;
    const allowedOrigins = (process.env.MCP_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
    if (typeof origin === "string" && !allowedOrigins.includes(origin)) {
      response.status(403).json({ error: { code: "ORIGIN_INVALID", message: "The request origin is not allowed." } });
      return;
    }
    if (request.method !== "POST" || request.headers["mcp-protocol-version"] !== PROTOCOL_VERSION) {
      response.status(400).json({ error: { code: "PROTOCOL_INVALID", message: "Use a supported Streamable HTTP POST request." } });
      return;
    }
    const contentType = request.headers["content-type"];
    const accept = request.headers.accept?.split(",").map((value) => value.trim().split(";", 1)[0]?.toLowerCase());
    if (typeof contentType !== "string" || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
      response.status(415).json({ error: { code: "CONTENT_TYPE_UNSUPPORTED", message: "MCP requests must use application/json." } });
      return;
    }
    if (!accept?.includes("application/json") || !accept.includes("text/event-stream")) {
      response.status(406).json({ error: { code: "CONTENT_NEGOTIATION_FAILED", message: "Use the supported MCP JSON request and response content types." } });
      return;
    }
    const length = request.headers["content-length"];
    if (length && (!/^\d+$/.test(length) || Number(length) > MAX_REQUEST_BYTES)) {
      response.status(413).json({ error: { code: "REQUEST_TOO_LARGE", message: "The request exceeds the allowed size." } });
      return;
    }
    if (this.activeRequests >= MAX_CONCURRENT_REQUESTS) {
      response.setHeader("Retry-After", "2");
      response.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many concurrent MCP requests." } });
      return;
    }
    this.activeRequests++;
    const timeout = setTimeout(() => { if (!response.headersSent) response.status(504).end(); }, 20_000);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timeout);
      this.activeRequests--;
    };
    request.setTimeout(20_000);
    try {
      const accessToken = request.headers.authorization;
      const challenge = `Bearer resource_metadata="${this.resource.origin}/.well-known/oauth-protected-resource/mcp"`;
      if (typeof accessToken !== "string" || !/^Bearer\s/i.test(accessToken)) {
        response.setHeader("WWW-Authenticate", challenge).status(401).json({ error: { code: "AUTH_REQUIRED", message: "A valid OAuth access token is required." } });
        return;
      }
      if (!/^Bearer [A-Za-z0-9_-]{32,512}$/.test(accessToken)) {
        response.setHeader("WWW-Authenticate", `${challenge}, error="invalid_token"`).status(401).json({ error: { code: "TOKEN_INVALID", message: "The access token is invalid or expired." } });
        return;
      }
      const token = await this.provider.AccessToken.find(accessToken.slice(7));
      if (!token || token.isExpired || token.aud !== this.resource.href || !token.grantId || !token.clientId) {
        response.setHeader("WWW-Authenticate", `${challenge}, error="invalid_token"`);
        response.status(401).json({ error: { code: "TOKEN_INVALID", message: "The access token is invalid or expired." } });
        return;
      }
      const grant = await this.persistence.authorizeGrant(token.grantId, token.clientId);
      if (!grant || !grant.access_enabled) {
        response.status(403).json({ error: { code: "MCP_ACCESS_DISABLED", message: "This integration is not currently authorized." } });
        return;
      }
      const providerGrant = await this.provider.Grant.find(token.grantId);
      if (!providerGrant) {
        response.status(403).json({ error: { code: "MCP_ACCESS_DISABLED", message: "This integration is not currently authorized." } });
        return;
      }
      const minute = Math.floor(Date.now() / 60_000) * 60_000;
      const bucket = this.requestBuckets.get(token.clientId);
      if (!bucket || bucket.startedAt !== minute) this.requestBuckets.set(token.clientId, { startedAt: minute, count: 1 });
      else if (bucket.count >= MAX_REQUESTS_PER_INTEGRATION_PER_MINUTE) {
        response.setHeader("Retry-After", String(Math.max(1, Math.ceil((minute + 60_000 - Date.now()) / 1000))));
        response.status(429).json({ error: { code: "RATE_LIMITED", message: "The integration request limit was reached." } });
        return;
      } else bucket.count++;
      const tokenScopes = parseMcpScopeString(token.scope);
      const providerScopes = parseMcpScopeString(providerGrant.getResourceScope(this.resource.href));
      if (!tokenScopes || !providerScopes || !tokenScopes.every((scope) => grant.scopes.includes(scope) && providerScopes.includes(scope))) {
        response.status(403).json({ error: { code: "SCOPE_REVOKED", message: "The integration permissions have changed." } });
        return;
      }
      const parsed = await readMcpJsonBody(request);
      if (parsed.kind === "too_large") {
        response.status(413).json({ error: { code: "REQUEST_TOO_LARGE", message: "The request exceeds the allowed size." } });
        return;
      }
      if (parsed.kind === "invalid_json") {
        response.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      if (!matchesMcpRequestHeaders(request.headers, parsed.body)) {
        response.status(400).json(mcpHeaderMismatchResponse(parsed.body));
        return;
      }

      // Authorization may change while the request body is being received.
      // Re-read every token and grant source immediately before tool dispatch.
      const currentToken = await this.provider.AccessToken.find(accessToken.slice(7));
      if (!currentToken || currentToken.isExpired || currentToken.aud !== this.resource.href || currentToken.grantId !== token.grantId || currentToken.clientId !== token.clientId) {
        response.setHeader("WWW-Authenticate", `${challenge}, error="invalid_token"`);
        response.status(401).json({ error: { code: "TOKEN_INVALID", message: "The access token is invalid or expired." } });
        return;
      }
      const currentGrant = await this.persistence.authorizeGrant(currentToken.grantId, currentToken.clientId);
      if (!currentGrant || !currentGrant.access_enabled) {
        response.status(403).json({ error: { code: "MCP_ACCESS_DISABLED", message: "This integration is not currently authorized." } });
        return;
      }
      const currentProviderGrant = await this.provider.Grant.find(currentToken.grantId);
      if (!currentProviderGrant) {
        response.status(403).json({ error: { code: "MCP_ACCESS_DISABLED", message: "This integration is not currently authorized." } });
        return;
      }
      const currentTokenScopes = parseMcpScopeString(currentToken.scope);
      const currentProviderScopes = parseMcpScopeString(currentProviderGrant.getResourceScope(this.resource.href));
      const effectiveScopes = currentTokenScopes?.filter((scope) => currentGrant.scopes.includes(scope) && currentProviderScopes?.includes(scope));
      if (!currentTokenScopes || !currentProviderScopes || !effectiveScopes || effectiveScopes.length !== currentTokenScopes.length) {
        response.status(403).json({ error: { code: "SCOPE_REVOKED", message: "The integration permissions have changed." } });
        return;
      }
      if (!await this.persistence.markGrantUsed(currentToken.grantId, currentToken.clientId, currentGrant.scopes)) {
        response.status(403).json({ error: { code: "MCP_ACCESS_DISABLED", message: "This integration is not currently authorized." } });
        return;
      }
      const writeGate = await this.persistence.writeGateState();
      request.aurayMcp = {
        clientId: currentToken.clientId, integrationId: currentGrant.client_record_id, scopes: effectiveScopes, requestId,
        writeEnabled: writeGate.enabled && process.env.MCP_EXTERNAL_WRITES_ENABLED === "true",
        accessTokenRecordId: oidcRecordLookupKey(accessToken.slice(7)), providerGrantId: currentToken.grantId,
        providerGrantRecordId: oidcRecordLookupKey(currentToken.grantId), resourceAudience: this.resource.href,
      };
      if (!request.aurayMcp) throw new ServiceUnavailableException();
      // The SDK builds a fresh protocol server for this request. Capturing the
      // validated grant here keeps tool discovery and dispatch request-scoped.
      const handler = this.createRequestHandler(request.aurayMcp);
      await handler(request, response, parsed.body);
    } catch {
      if (!response.headersSent && !response.destroyed) response.status(503).json({ error: { code: "MCP_TEMPORARY_UNAVAILABLE", message: "The MCP request could not be completed." } });
    } finally {
      // A disconnected or timed-out response does not cancel downstream work.
      // Keep the admission slot until the handler and its database work settle.
      release();
    }
  }

  async ownerState(request: OwnerRequest): Promise<Record<string, unknown>> {
    await this.adminAuth.authenticate(request, false);
    const ownerAccessEnabled = await this.persistence.ownerAccessEnabled();
    const writeGate = await this.persistence.writeGateState();
    return { data: {
      deploymentEnabled: this.deploymentEnabled,
      endpointConfigured: Boolean(this.resource && this.issuer && this.provider),
      endpoint: this.deploymentEnabled ? this.resource?.href ?? null : null,
      issuer: this.deploymentEnabled ? this.issuer?.href ?? null : null,
      ownerAccessEnabled,
      externalWritesEnabled: writeGate.enabled && process.env.MCP_EXTERNAL_WRITES_ENABLED === "true" && enabledMcpWriteCapabilities().length > 0,
      writeGateEnabled: writeGate.enabled,
      writeDeploymentConfigured: process.env.MCP_EXTERNAL_WRITES_ENABLED === "true" && enabledMcpWriteCapabilities().length > 0,
      supportedProtocolVersion: PROTOCOL_VERSION,
      clientRegistration: "owner-managed pre-registration",
      cimdEnabled: false,
      dcrEnabled: false,
    } };
  }

  async listIntegrations(request: OwnerRequest): Promise<Record<string, unknown>> {
    await this.adminAuth.authenticate(request, false);
    const rows = await this.persistence.listClients();
    return { data: rows.map((row) => ({ id: row.id, clientId: row.client_id, name: row.client_name, applicationType: row.application_type, redirects: row.redirect_uris, registeredAt: row.created_at, revoked: Boolean(row.revoked_at || row.grant_revoked_at), scopes: row.scopes ?? [], consentedAt: row.consented_at, lastActivityAt: row.last_used_at })) };
  }

  async registerClient(request: OwnerRequest, input: { clientId: string; name: string; applicationType: "web" | "native"; redirectUris: string[] }): Promise<Record<string, unknown>> {
    await this.adminAuth.authenticate(request, true);
    if (!this.provider || !this.persistence.hasDatabase()) throw new ServiceUnavailableException();
    if (typeof input.clientId !== "string" || input.clientId.length > 512 || typeof input.name !== "string" || input.name.trim().length < 1 || input.name.length > 160 || !["web", "native"].includes(input.applicationType) || !Array.isArray(input.redirectUris) || input.redirectUris.length < 1 || input.redirectUris.length > 8) throw new BadRequestException({ code: "MCP_CLIENT_INVALID" });
    let clientIdUrl: URL;
    try { clientIdUrl = new URL(input.clientId); } catch { throw new BadRequestException({ code: "MCP_CLIENT_ID_INVALID" }); }
    if (clientIdUrl.protocol !== "https:" || clientIdUrl.username || clientIdUrl.password || clientIdUrl.hash || clientIdUrl.pathname === "/" || clientIdUrl.href !== input.clientId) throw new BadRequestException({ code: "MCP_CLIENT_ID_INVALID" });
    const redirects = [...new Set(input.redirectUris.map((uri) => validateRedirect(input.applicationType, uri)))];
    if (redirects.length !== input.redirectUris.length) throw new BadRequestException({ code: "MCP_REDIRECT_DUPLICATE" });
    const ClientModel = this.provider.Client as unknown as {
      new(metadata: Record<string, unknown>): { clientId: string; metadata(): Record<string, unknown> };
      adapter: { upsert(id: string, payload: Record<string, unknown>): Promise<void> };
    };
    const oidcClient = new ClientModel({ client_id: input.clientId, client_name: input.name.trim(), application_type: input.applicationType, redirect_uris: redirects, response_types: ["code"], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none" });
    let id: string;
    try {
      id = await this.persistence.registerClient(input.clientId, input.name.trim(), input.applicationType, redirects, oidcClient.metadata());
    } catch (error) {
      const databaseError = error as { code?: string; message?: string };
      if (databaseError.code === "23505" || databaseError.message === "OAuth client metadata already exists.") throw new ConflictException({ code: "MCP_CLIENT_EXISTS" });
      throw error;
    }
    return { data: { id, clientId: input.clientId, name: input.name.trim(), applicationType: input.applicationType, redirectUris: redirects } };
  }

  async setOwnerAccess(request: OwnerRequest, enabled: boolean, proof?: { password: string; code: string }): Promise<Record<string, unknown>> {
    const owner = await this.adminAuth.authenticate(request, true);
    if (enabled && (!proof || !(await this.adminAuth.verifyFreshOwner(proof.password, proof.code, request)))) throw new ForbiddenException({ code: "FRESH_OWNER_VERIFICATION_REQUIRED" });
    await this.persistence.setOwnerAccess(enabled, owner.adminId);
    return { data: { accessEnabled: enabled } };
  }

  async setOwnerWriteGate(request: OwnerRequest, enabled: boolean, proof?: { password: string; code: string }): Promise<Record<string, unknown>> {
    const owner = await this.adminAuth.authenticate(request, true);
    if (enabled && (process.env.MCP_EXTERNAL_WRITES_ENABLED !== "true" || enabledMcpWriteCapabilities().length === 0)) throw new ServiceUnavailableException({ code: "MCP_WRITE_DEPLOYMENT_DISABLED" });
    if (enabled && (!proof || !(await this.adminAuth.verifyFreshOwner(proof.password, proof.code, request)))) throw new ForbiddenException({ code: "FRESH_OWNER_VERIFICATION_REQUIRED" });
    await this.persistence.setOwnerWriteGate(enabled, owner.adminId);
    return { data: { writeGateEnabled: enabled } };
  }

  async interactionDetails(request: OwnerRequest, uid: string): Promise<Record<string, unknown>> {
    await this.adminAuth.authenticate(request, false);
    const interaction = await this.getInteraction(uid);
    const clientId = String(interaction.params.client_id ?? "");
    const record = await this.persistence.clientForConsent(clientId);
    if (!record || record.revoked_at || !this.deploymentEnabled) throw new ForbiddenException({ code: "MCP_CLIENT_UNAVAILABLE" });
    return { data: safeInteraction(interaction, record.client_name, await this.currentConsentScopes(), MCP_SCOPE_DESCRIPTIONS) };
  }

  async completeInteraction(request: OwnerRequest, input: { uid: string; approve: boolean; scopes: unknown; password?: string; code?: string }): Promise<Record<string, unknown>> {
    await this.adminAuth.authenticate(request, true);
    const interaction = await this.getInteraction(input.uid);
    const details = await this.interactionDetails(request, input.uid);
    const data = details.data as { requestedScopes: McpScope[]; availableScopes: McpScope[]; clientName: string };
    if (input.approve) {
      if (!(await this.persistence.ownerAccessEnabled())) throw new ForbiddenException({ code: "MCP_ACCESS_DISABLED" });
    }
    const scopes = input.approve ? parseMcpScopes(input.scopes) : [];
    if (input.approve && (!scopes || scopes.length === 0 || scopes.some((scope) => !data.availableScopes.includes(scope)))) throw new BadRequestException({ code: "MCP_SCOPE_INVALID" });
    if (input.approve && scopes?.includes("actions:delegate") && !scopes.some((scope) => MCP_MUTATION_SCOPES.includes(scope))) throw new BadRequestException({ code: "MCP_DELEGATION_REQUIRES_MUTATION_SCOPE" });
    if (input.approve && (!scopes || scopes.length === 0)) throw new BadRequestException({ code: "MCP_SCOPE_INVALID" });
    if (input.approve && (!input.password || !input.code || !(await this.adminAuth.verifyFreshOwner(input.password, input.code, request)))) throw new ForbiddenException({ code: "FRESH_OWNER_VERIFICATION_REQUIRED" });
    if (!input.approve) {
      interaction.result = { error: "access_denied", error_description: "The owner declined this authorization request." };
      const ttl = Math.max(0, interaction.exp - Math.floor(Date.now() / 1000));
      const stored = await interaction.getValueAndPayload();
      await this.persistence.saveDeniedInteraction(interaction.uid, stored.payload, ttl);
      return { data: { redirectTo: interaction.returnTo, approved: false } };
    }

    const clientId = String(interaction.params.client_id ?? "");
    const clientRecordId = await this.persistence.activeClientRecord(clientId);
    if (!clientRecordId) throw new ForbiddenException({ code: "MCP_CLIENT_UNAVAILABLE" });
    return this.persistence.withClientMutationLock(clientRecordId, async () => {
      let providerGrantWritten = false;
      try {
        if (!await this.persistence.ownerAccessEnabled() || await this.persistence.activeClientRecord(clientId) !== clientRecordId) {
          throw new ForbiddenException({ code: "MCP_CLIENT_UNAVAILABLE" });
        }
        const currentInteraction = await this.getInteraction(input.uid);
        if (String(currentInteraction.params.client_id ?? "") !== clientId) throw new ForbiddenException({ code: "MCP_INTERACTION_INVALID" });
        const currentDetails = safeInteraction(currentInteraction, data.clientName, await this.currentConsentScopes(), MCP_SCOPE_DESCRIPTIONS) as { availableScopes: McpScope[]; requestedScopes: McpScope[] };
        if (scopes!.some((scope) => !currentDetails.availableScopes.includes(scope))) throw new BadRequestException({ code: "MCP_SCOPE_INVALID" });

        let providerGrant = currentInteraction.grantId ? await this.provider?.Grant.find(currentInteraction.grantId) : undefined;
        if (!providerGrant) providerGrant = new this.provider!.Grant({ accountId: "1", clientId });
        const resource = this.resource!.href;
        const grantedScopes = [...new Set([...providerGrant.getResourceScope(resource).split(" ").filter(Boolean), ...scopes!])];
        const rejectedScopes = new Set([
          ...providerGrant.getRejectedResourceScope(resource).split(" ").filter(Boolean),
          ...currentDetails.requestedScopes.filter((scope) => !scopes!.includes(scope)),
        ]);
        for (const scope of grantedScopes) rejectedScopes.delete(scope);
        const rejectedResources = { ...providerGrant.rejected?.resources };
        delete rejectedResources[resource];
        if (rejectedScopes.size > 0) rejectedResources[resource] = [...rejectedScopes].join(" ");
        providerGrant.resources = { ...providerGrant.resources, [resource]: grantedScopes.join(" ") };
        providerGrant.rejected = { ...providerGrant.rejected, resources: rejectedResources };
        const grantId = await providerGrant.save();
        providerGrantWritten = true;
        await this.persistence.saveGrantLocked(clientRecordId, grantId, grantedScopes);
        currentInteraction.result = {
          ...(currentInteraction.session?.accountId === "1" ? {} : { login: { accountId: "1", authTime: Math.floor(Date.now() / 1000), acr: "urn:auray:owner-mfa", amr: ["pwd", "otp"] } }),
          consent: { grantId },
        };
        const ttl = Math.max(0, currentInteraction.exp - Math.floor(Date.now() / 1000));
        await currentInteraction.save(ttl);
        await this.audit(clientRecordId, "authorization.approved", "succeeded", { scopeCount: grantedScopes.length });
        return { data: { redirectTo: currentInteraction.returnTo, approved: true } };
      } catch (error) {
        if (providerGrantWritten) await this.persistence.revokeClientLocked(clientRecordId, {
          action: "authorization.approval_compensated", outcome: "failed", details: { reason: "approval_persistence_failed" },
        });
        throw error;
      }
    });
  }

  async revoke(request: OwnerRequest, clientRecordId: string): Promise<Record<string, unknown>> {
    const owner = await this.adminAuth.authenticate(request, true);
    if (!(await this.persistence.revokeClient(clientRecordId, {
      action: "integration.revoked", outcome: "succeeded", details: { ownerId: owner.adminId },
    }))) throw new BadRequestException({ code: "MCP_CLIENT_NOT_FOUND" });
    return { data: { revoked: true } };
  }

  async reduceScopes(request: OwnerRequest, clientRecordId: string, nextScopes: unknown): Promise<Record<string, unknown>> {
    await this.adminAuth.authenticate(request, true);
    const scopes = parseMcpScopes(nextScopes);
    if (!scopes || scopes.length === 0) throw new BadRequestException({ code: "MCP_SCOPE_INVALID" });
    if (!this.provider || !this.resource) throw new ServiceUnavailableException();
    return this.persistence.withClientMutationLock(clientRecordId, async () => {
      let restrictionCommitted = false;
      try {
        const current = await this.persistence.grantScopes(clientRecordId);
        if (!current?.provider_grant_id || scopes.some((scope) => !current.scopes.includes(scope))) throw new ConflictException({ code: "MCP_SCOPE_ELEVATION_REQUIRES_NEW_CONSENT" });
        const reduced = await this.persistence.reduceGrantScopesLocked(clientRecordId, scopes, {
          action: "integration.scopes_reduced", outcome: "succeeded", details: { scopeCount: scopes.length },
        });
        if (!reduced) throw new ConflictException({ code: "MCP_SCOPE_ELEVATION_REQUIRES_NEW_CONSENT" });
        restrictionCommitted = true;
        const providerGrant = await this.provider!.Grant.find(reduced.provider_grant_id);
        if (!providerGrant) throw new ConflictException({ code: "MCP_GRANT_UNAVAILABLE" });
        providerGrant.resources = { ...providerGrant.resources, [this.resource!.href]: scopes.join(" ") };
        await providerGrant.save();
        return { data: { scopes: reduced.scopes } };
      } catch (error) {
        if (restrictionCommitted) await this.persistence.revokeClientLocked(clientRecordId, {
          action: "integration.scope_reduction_compensated", outcome: "failed", details: { reason: "scope_reduction_persistence_failed" },
        });
        throw error;
      }
    });
  }

  async recentActivity(request: OwnerRequest): Promise<Record<string, unknown>> {
    await this.adminAuth.authenticate(request, false);
    const rows = await this.persistence.recentActivity();
    return { data: rows.map((row) => ({ action: row.action, outcome: row.outcome, occurredAt: row.occurred_at, clientName: row.client_name, details: row.details })) };
  }

  private async currentConsentScopes(): Promise<McpScope[]> {
    const gate = await this.persistence.writeGateState();
    if (!gate.enabled || process.env.MCP_EXTERNAL_WRITES_ENABLED !== "true") return [...MCP_CONSENT_SCOPES];
    const writeScopes = enabledMcpWriteCapabilities().flatMap((capability) => MCP_WRITE_CAPABILITIES[capability].requiredScopes);
    return [...new Set<McpScope>([...MCP_CONSENT_SCOPES, ...writeScopes, ...(writeScopes.length ? ["actions:delegate" as const] : [])])];
  }

  async ownerActions(request: OwnerRequest): Promise<Record<string, unknown>> {
    const owner = await this.adminAuth.authenticate(request, false);
    const rows = await this.persistence.pendingActions(owner.adminId);
    return { data: rows.map((row) => this.ownerActionSummary(row)) };
  }

  async ownerActionActivity(request: OwnerRequest): Promise<Record<string, unknown>> {
    const owner = await this.adminAuth.authenticate(request, false);
    const rows = await this.persistence.ownerActionActivity(owner.adminId);
    return { data: rows.map((row) => ({ action: row.action, outcome: row.outcome, occurredAt: row.occurred_at, clientName: row.client_name, details: row.details })) };
  }

  async ownerAction(request: OwnerRequest, actionId: string): Promise<Record<string, unknown>> {
    const owner = await this.adminAuth.authenticate(request, false);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actionId)) throw new BadRequestException({ code: "MCP_ACTION_UNAVAILABLE" });
    const action = await this.persistence.ownerAction(actionId.toLowerCase(), owner.adminId);
    if (!action) throw new BadRequestException({ code: "MCP_ACTION_UNAVAILABLE" });
    return { data: { ...this.ownerActionSummary(action), arguments: action.normalized_arguments, expectedState: action.expected_state, requiredScopes: action.required_scopes, digest: action.request_digest } };
  }

  async decideOwnerAction(request: OwnerRequest, actionId: string, input: { decision: "approved" | "rejected"; password: string; code: string }): Promise<Record<string, unknown>> {
    const owner = await this.adminAuth.authenticate(request, true);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actionId)) throw new BadRequestException({ code: "MCP_ACTION_UNAVAILABLE" });
    if (!await this.adminAuth.verifyFreshOwner(input.password, input.code, request)) throw new ForbiddenException({ code: "FRESH_OWNER_VERIFICATION_REQUIRED" });
    const action = await this.persistence.decideAction(actionId.toLowerCase(), owner.adminId, input.decision, { method: "fresh_password_totp", verifiedAt: new Date().toISOString() });
    if (!action) throw new BadRequestException({ code: "MCP_ACTION_UNAVAILABLE" });
    return { data: this.ownerActionSummary(action) };
  }

  private ownerActionSummary(action: import("./mcp-persistence.service.js").McpActionRow): Record<string, unknown> {
    return {
      id: action.id, capability: action.capability, status: action.status, risk: action.risk,
      authorizationBasis: action.authorization_basis,
      integrationName: (action as typeof action & { client_name?: string }).client_name ?? null,
      oauthClientId: action.oauth_client_id,
      target: action.operation_target, requiredScopes: action.required_scopes,
      createdAt: action.created_at, expiresAt: action.expires_at,
      outcome: action.outcome, safeResult: action.safe_result, safeFailureCode: action.safe_failure_code,
      arguments: action.normalized_arguments, expectedState: action.expected_state, digest: action.request_digest,
    };
  }

  private async getInteraction(uid: string): Promise<InteractionRecord> {
    if (!this.provider || !/^[A-Za-z0-9_-]{12,128}$/.test(uid)) throw new BadRequestException({ code: "MCP_INTERACTION_INVALID" });
    const interaction = await this.provider.Interaction.find(uid) as InteractionRecord | undefined;
    if (!interaction || interaction.exp <= Math.floor(Date.now() / 1000)) throw new UnauthorizedException({ code: "MCP_INTERACTION_EXPIRED" });
    const redirectUri = interaction.params.redirect_uri;
    const clientId = String(interaction.params.client_id ?? "");
    const requestedRedirect = typeof redirectUri === "string" ? redirectUri : "";
    const registered = await this.persistence.registeredRedirects(clientId);
    if (!registered || registered.revoked_at || !registered.redirect_uris.some((item) => redirectMatches(item, requestedRedirect, String(interaction.params.code_challenge_method ?? "")))) throw new ForbiddenException({ code: "MCP_CLIENT_UNAVAILABLE" });
    return interaction;
  }

  private async audit(clientRecordId: string | null, action: string, outcome: "succeeded" | "denied" | "failed", details: Record<string, unknown>): Promise<void> {
    await this.persistence.audit(clientRecordId, action, outcome, details);
  }
}

function redirectMatches(registered: string, requested: string, method: string): boolean {
  if (registered === requested) return true;
  if (method === "" || method !== "S256") return false;
  try {
    const left = new URL(registered); const right = new URL(requested);
    const literalLoopback = (url: URL) => url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "[::1]");
    return literalLoopback(left) && literalLoopback(right) && left.protocol === right.protocol && left.hostname === right.hostname && left.pathname === right.pathname && left.search === right.search;
  } catch { return false; }
}
