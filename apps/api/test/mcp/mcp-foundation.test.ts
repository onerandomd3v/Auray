import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import type { Pool } from "pg";
import type { AdminAuthService } from "../../src/admin-auth/admin-auth.service.js";
import { McpPersistenceService } from "../../src/mcp/mcp-persistence.service.js";
import { McpService, type McpHttpApp } from "../../src/mcp/mcp.service.js";
import { loadMcpRouteConfiguration, validateEnvironment } from "../../src/runtime-config.js";
import { hasDiagnosticScope, parseMcpScopeString, parseMcpScopes } from "../../src/mcp/mcp-scopes.js";
import { oidcRecordLookupKey, PostgresOidcAdapter } from "../../src/mcp/postgres-oidc-adapter.js";
import { matchesMcpRequestHeaders, mcpHeaderMismatchResponse } from "../../src/mcp/mcp-request-headers.js";

test("MCP request headers match the JSON-RPC method, protocol version and named capability", () => {
  const baseHeaders = {
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": "tools/call",
    "mcp-name": "diagnostic_ping",
  };
  const request = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "diagnostic_ping", _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
  };
  assert.equal(matchesMcpRequestHeaders(baseHeaders, request), true);
  assert.equal(matchesMcpRequestHeaders({ ...baseHeaders, "mcp-name": "other_tool" }, request), false);
  assert.equal(matchesMcpRequestHeaders({ ...baseHeaders, "mcp-method": "resources/read" }, request), false);
  assert.equal(matchesMcpRequestHeaders({ ...baseHeaders, "mcp-protocol-version": "2025-11-25" }, request), false);
  assert.deepEqual(mcpHeaderMismatchResponse(request), {
    jsonrpc: "2.0", id: 1,
    error: { code: -32020, message: "MCP request headers do not match the JSON-RPC message." },
  });
});

test("MCP request name headers decode the protocol base64 sentinel and are omitted for unnamed methods", () => {
  const version = "2026-07-28";
  const toolsList = { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": version } } };
  assert.equal(matchesMcpRequestHeaders({ "mcp-protocol-version": version, "mcp-method": "tools/list" }, toolsList), true);
  assert.equal(matchesMcpRequestHeaders({ "mcp-protocol-version": version, "mcp-method": "tools/list", "mcp-name": "unexpected" }, toolsList), false);

  const unicodeName = "café";
  const namedRequest = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: unicodeName, _meta: { "io.modelcontextprotocol/protocolVersion": version } } };
  const encodedName = `=?base64?${Buffer.from(unicodeName).toString("base64")}?=`;
  assert.equal(matchesMcpRequestHeaders({ "mcp-protocol-version": version, "mcp-method": "tools/call", "mcp-name": encodedName }, namedRequest), true);
});

test("MCP scopes accept only unique members of the fixed allowlist", () => {
  assert.deepEqual(parseMcpScopes(["mcp:diagnostic"]), ["mcp:diagnostic"]);
  assert.equal(hasDiagnosticScope(["analytics:read"]), false);
  assert.equal(hasDiagnosticScope(["mcp:diagnostic"]), true);
  assert.deepEqual(parseMcpScopes(["analytics:read", "orders:read"]), ["analytics:read", "orders:read"]);
  assert.deepEqual(parseMcpScopeString("analytics:read  orders:read"), ["analytics:read", "orders:read"]);
  assert.equal(parseMcpScopes(["analytics:read", "unknown:write"]), null);
  assert.equal(parseMcpScopes(["analytics:read", "analytics:read"]), null);
  assert.deepEqual(parseMcpScopeString(""), []);
});

test("OAuth consume is a single-use, expiry-checked database compare-and-set", async () => {
  const statements: string[] = [];
  const pool = {
    query: async (sql: string) => { statements.push(sql); return { rowCount: 1, rows: [] }; },
  } as unknown as Pool;
  const adapter = new PostgresOidcAdapter("AuthorizationCode", pool);
  await adapter.consume("code-id");
  assert.match(statements[0]!, /consumed_at is null/);
  assert.match(statements[0]!, /expires_at>clock_timestamp\(\)/);
  assert.match(statements[0]!, /returning record_id/);
});

test("OAuth consume rejects replay when the database compare-and-set updates no row", async () => {
  const pool = {
    query: async () => ({ rowCount: 0, rows: [] }),
  } as unknown as Pool;
  const adapter = new PostgresOidcAdapter("AuthorizationCode", pool);
  await assert.rejects(adapter.consume("used-code"), /expired or already consumed/);
});

test("marking a grant used succeeds only while its owner gate, client, grant and scopes still match", async () => {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  let rowCount: number | null = 1;
  const persistence = new McpPersistenceService({
    query: async (sql: string, values: unknown[]) => { statements.push({ sql, values }); return { rowCount, rows: [] }; },
  } as never);
  assert.equal(await persistence.markGrantUsed("provider-grant", "client-id", ["orders:read"]), true);
  rowCount = 0;
  assert.equal(await persistence.markGrantUsed("provider-grant", "client-id", ["orders:read"]), false);
  assert.match(statements[0]?.sql ?? "", /s\.access_enabled=true/);
  assert.match(statements[0]?.sql ?? "", /c\.revoked_at is null and g\.revoked_at is null/);
  assert.match(statements[0]?.sql ?? "", /g\.scopes=\$3::text\[\]/);
  assert.deepEqual(statements[0]?.values, ["provider-grant", "client-id", ["orders:read"]]);
});

test("OAuth replay-detection records insert once unless the prior record expired", async () => {
  const statements: string[] = [];
  const pool = {
    query: async (sql: string) => { statements.push(sql); return { rowCount: 0, rows: [] }; },
  } as unknown as Pool;
  const adapter = new PostgresOidcAdapter("ReplayDetection", pool);
  await assert.rejects(adapter.upsert("jti", {}, 30), /already exists/);
  assert.match(statements[0]!, /where mcp_oauth_records\.expires_at <= clock_timestamp\(\)/);
});

test("OAuth adapter stores only a one-way key for token record IDs", async () => {
  let params: unknown[] = [];
  const pool = {
    query: async (_sql: string, values: unknown[]) => { params = values; return { rowCount: 1, rows: [] }; },
  } as unknown as Pool;
  const adapter = new PostgresOidcAdapter("AccessToken", pool);
  const bearer = "opaque-bearer-token-never-store-this-value";
  await adapter.upsert(bearer, { clientId: "client-1" }, 300);
  assert.notEqual(params[1], bearer);
  assert.match(String(params[1]), /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(params).includes(bearer), false);
});

test("OAuth adapter deletes records using the same one-way lookup key", async () => {
  let params: unknown[] = [];
  const pool = {
    query: async (_sql: string, values: unknown[]) => { params = values; return { rowCount: 1, rows: [] }; },
  } as unknown as Pool;
  const adapter = new PostgresOidcAdapter("Client", pool);
  await adapter.destroy("https://agent.example.test/mcp");
  assert.equal(params[0], "Client");
  assert.notEqual(params[1], "https://agent.example.test/mcp");
  assert.match(String(params[1]), /^[a-f0-9]{64}$/);
});

test("OAuth provider publishes path-aware authorization-server metadata and accepts owner-managed client registration", async (context) => {
  const variables = ["MCP_ENABLED", "MCP_RESOURCE_URI", "MCP_OAUTH_ISSUER", "MCP_OAUTH_JWKS", "MCP_COOKIE_KEYS", "ADMIN_AUTH_ORIGIN"] as const;
  const previous = Object.fromEntries(variables.map((key) => [key, process.env[key]]));
  context.after(() => { for (const key of variables) { const value = previous[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const signingJwk = { ...(privateKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "test-signing-key", alg: "RS256", use: "sig" };
  process.env.MCP_ENABLED = "true";
  process.env.MCP_RESOURCE_URI = "https://api.example.test/mcp";
  process.env.MCP_OAUTH_ISSUER = "https://api.example.test/oauth";
  process.env.MCP_OAUTH_JWKS = JSON.stringify({ keys: [signingJwk] });
  process.env.MCP_COOKIE_KEYS = Buffer.alloc(32, 7).toString("base64url");
  process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.test";
  const oidcClients = new Map<string, Record<string, unknown>>();
  const persistence = {
    hasDatabase: () => true,
    oidcAdapter: (model: string) => model === "Client" ? {
      upsert: async (id: string, payload: Record<string, unknown>) => { oidcClients.set(id, payload); },
      find: async (id: string) => oidcClients.get(id),
    } : {},
    registerClient: async (clientId: string, name: string, applicationType: string, redirects: string[], metadata: Record<string, unknown>) => {
      oidcClients.set(clientId, metadata);
      void name; void applicationType; void redirects;
      return "00000000-0000-4000-8000-000000000001";
    },
    audit: async () => undefined,
  } as unknown as McpPersistenceService;
  const service = new McpService(persistence, { authenticate: async () => ({ adminId: "owner-id" }) } as unknown as AdminAuthService);
  const getHandlers = new Map<string, (request: never, response: never) => void>();
  const app = {
    get: (path: string, handler: (request: never, response: never) => void) => { getHandlers.set(path, handler); },
    use: () => undefined,
  } as unknown as McpHttpApp;
  service.mount(app);
  const metadataHandler = getHandlers.get("/.well-known/oauth-authorization-server/oauth");
  assert.ok(metadataHandler, "expected RFC 8414 path-aware discovery route");
  let metadata: Record<string, unknown> | undefined;
  const response = {
    setHeader: () => undefined,
    json: (body: Record<string, unknown>) => { metadata = body; return response; },
  };
  metadataHandler(undefined as never, response as never);
  assert.equal(metadata?.issuer, "https://api.example.test/oauth");
  assert.equal(metadata?.authorization_endpoint, "https://api.example.test/oauth/auth");
  assert.equal(metadata?.token_endpoint, "https://api.example.test/oauth/token");
  assert.deepEqual(metadata?.code_challenge_methods_supported, ["S256"]);

  await service.registerClient({ headers: {} } as never, {
    clientId: "https://agent.example.test/mcp",
    name: "Test agent",
    applicationType: "native",
    redirectUris: ["http://127.0.0.1:43123/callback"],
  });
  const registeredClient = oidcClients.get("https://agent.example.test/mcp");
  assert.equal(registeredClient?.client_name, "Test agent");
  assert.deepEqual(registeredClient?.grant_types, ["authorization_code", "refresh_token"]);
  assert.deepEqual(registeredClient?.response_types, ["code"]);
});

test("write scopes appear in fresh OAuth consent only when the owner gate and deployment allowlist are active", async (context) => {
  const previousEnabled = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const previousCapabilities = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = "create_product_draft,adjust_variant_stock,correct_order_customer_association,initiate_refund";
  context.after(() => {
    if (previousEnabled === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = previousEnabled;
    if (previousCapabilities === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = previousCapabilities;
  });
  const service = Object.create(McpService.prototype) as McpService;
  Object.assign(service, { persistence: { writeGateState: async () => ({ enabled: true, generation: 2 }) } });
  const scopes = await (service as unknown as { currentConsentScopes(): Promise<string[]> }).currentConsentScopes();
  assert.ok(scopes.includes("catalogue:write"));
  assert.ok(scopes.includes("inventory:adjust"));
  assert.ok(scopes.includes("actions:delegate"));
  assert.equal(scopes.includes("customers:correct"), true);
  assert.equal(scopes.includes("refunds:initiate"), false);
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "false";
  assert.equal((await (service as unknown as { currentConsentScopes(): Promise<string[]> }).currentConsentScopes()).includes("catalogue:write"), false);
  assert.equal((await (service as unknown as { currentConsentScopes(): Promise<string[]> }).currentConsentScopes()).includes("actions:delegate"), false);
});

test("owner consent stores only selected read scopes and preserves the OAuth resume handoff", async () => {
  const futureExpiry = Math.floor(Date.now() / 1000) + 300;
  const savedGrants: unknown[] = [];
  const auditEvents: unknown[] = [];
  const interaction = {
    uid: "interaction_uid_1234",
    exp: futureExpiry,
    params: {
      client_id: "https://agent.example.test/mcp",
      redirect_uri: "http://127.0.0.1:43123/callback",
      code_challenge_method: "S256",
      scope: "mcp:diagnostic analytics:read catalogue:write",
    },
    prompt: { name: "consent" },
    session: null,
    grantId: undefined,
    returnTo: "https://api.example.test/oauth/resume?uid=interaction_uid_1234",
    save: async () => interaction.uid,
  };
  class Grant {
    resources: Record<string, string> = {};
    rejected: { resources: Record<string, string> } = { resources: {} };
    constructor(input: Record<string, unknown>) { void input; }
    getResourceScope(resource: string) { return this.resources[resource] ?? ""; }
    getRejectedResourceScope(resource: string) { return this.rejected.resources[resource] ?? ""; }
    rejectResourceScope(resource: string, scopes: string[]) { this.rejected.resources[resource] = scopes.join(" "); }
    async save() { savedGrants.push({ resources: { ...this.resources }, rejected: { resources: { ...this.rejected.resources } } }); return "provider-grant-id"; }
    static async find() { return undefined; }
  }
  const service = Object.create(McpService.prototype) as McpService;
  Object.assign(service, {
    deploymentEnabled: true,
    resource: new URL("https://api.example.test/mcp"),
    issuer: new URL("https://api.example.test/oauth"),
    adminAuth: {
      authenticate: async () => ({ adminId: "owner-id" }),
      verifyFreshOwner: async () => true,
    },
    persistence: {
      ownerAccessEnabled: async () => true,
      writeGateState: async () => ({ enabled: false, generation: 1 }),
      registeredRedirects: async () => ({ redirect_uris: [interaction.params.redirect_uri], revoked_at: null }),
      clientForConsent: async () => ({ client_name: "Test agent", revoked_at: null }),
      activeClientRecord: async () => "00000000-0000-4000-8000-000000000001",
      withClientMutationLock: async (_id: string, operation: () => Promise<unknown>) => operation(),
      saveGrantLocked: async (...args: unknown[]) => { savedGrants.push(args); },
      audit: async (...args: unknown[]) => { auditEvents.push(args); },
    },
    provider: {
      Interaction: { find: async () => interaction },
      Grant,
    },
  });

  const request = { headers: {} } as never;
  const approved = await service.completeInteraction(request, {
    uid: interaction.uid,
    approve: true,
    scopes: ["mcp:diagnostic"],
    password: "fresh-owner-password",
    code: "123456",
  });
  assert.deepEqual(approved, { data: { redirectTo: interaction.returnTo, approved: true } });
  const result = interaction.result as { login: { accountId: string; authTime: number; acr: string; amr: string[] }; consent: { grantId: string } };
  assert.equal(result.login.accountId, "1");
  assert.equal(typeof result.login.authTime, "number");
  assert.equal(result.login.acr, "urn:auray:owner-mfa");
  assert.deepEqual(result.login.amr, ["pwd", "otp"]);
  assert.equal(result.consent.grantId, "provider-grant-id");
  assert.deepEqual(savedGrants[0], {
    resources: { "https://api.example.test/mcp": "mcp:diagnostic" },
    rejected: { resources: { "https://api.example.test/mcp": "analytics:read catalogue:write" } },
  });
  assert.equal(auditEvents.length, 1);
  await assert.rejects(service.completeInteraction(request, {
    uid: interaction.uid,
    approve: true,
    scopes: [],
    password: "fresh-owner-password",
    code: "123456",
  }));
  await assert.rejects(service.completeInteraction(request, {
    uid: interaction.uid,
    approve: true,
    scopes: ["catalogue:write"],
    password: "fresh-owner-password",
    code: "123456",
  }), { status: 400 });
});

test("MCP transport passes bounded JSON to the SDK after the live grant checks without requiring diagnostic scope", async (context) => {
  const previousJwks = process.env.MCP_OAUTH_JWKS;
  const previousCookieKeys = process.env.MCP_COOKIE_KEYS;
  process.env.MCP_OAUTH_JWKS = "test-key-material";
  process.env.MCP_COOKIE_KEYS = "test-cookie-key";
  context.after(() => {
    if (previousJwks === undefined) delete process.env.MCP_OAUTH_JWKS; else process.env.MCP_OAUTH_JWKS = previousJwks;
    if (previousCookieKeys === undefined) delete process.env.MCP_COOKIE_KEYS; else process.env.MCP_COOKIE_KEYS = previousCookieKeys;
  });
  const resource = new URL("https://api.example.test/mcp");
  const body = {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "diagnostic_ping", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
  };
  const makeRequest = (authorization?: string, bodySource: string | AsyncIterable<string> = JSON.stringify(body)) => Object.assign(Readable.from(typeof bodySource === "string" ? [bodySource] : bodySource), {
    method: "POST", url: "/mcp", originalUrl: "/mcp",
    headers: {
      host: resource.host, ...(authorization === undefined ? { authorization: `Bearer ${"a".repeat(40)}` } : authorization ? { authorization } : {}),
      "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "diagnostic_ping",
      "content-type": "application/json", accept: "application/json, text/event-stream",
    },
    setTimeout: () => undefined,
  });
  class Response extends EventEmitter {
    headersSent = false;
    destroyed = false;
    statusCode = 200;
    headers = new Map<string, string>();
    payload: unknown;
    setHeader(name: string, value: string) { this.headers.set(name.toLowerCase(), value); return this; }
    status(code: number) { this.statusCode = code; return this; }
    json(value: unknown) { this.payload = value; this.headersSent = true; this.emit("finish"); return this; }
    end() { this.headersSent = true; this.emit("finish"); return this; }
  }
  const response = new Response();
  const service = Object.create(McpService.prototype) as McpService;
  let sdkBody: unknown;
  let requestScopes: string[] = [];
  let handlerCalls = 0;
  let markGrantUsedCalls = 0;
  let handlerGate: Promise<void> | undefined;
  let handlerStarted: () => void = () => undefined;
  const activeRequests = () => (service as unknown as { activeRequests: number }).activeRequests;
  let providerScopes = "mcp:diagnostic";
  const grant: { access_enabled: boolean; scopes: string[]; revoked_at: Date | null } = { access_enabled: true, scopes: ["mcp:diagnostic"], revoked_at: null };
  Object.assign(service, {
    deploymentEnabled: true,
    resource,
    activeRequests: 0,
    requestBuckets: new Map(),
    persistence: {
      hasDatabase: () => true,
      writeGateState: async () => ({ enabled: false, generation: 1 }),
      authorizeGrant: async () => grant.revoked_at ? undefined : grant,
      markGrantUsed: async () => { markGrantUsedCalls += 1; return true; },
    },
    provider: {
      AccessToken: { find: async () => ({
        isExpired: false,
        aud: resource.href,
        grantId: "grant-id",
        clientId: "client-id",
        scope: "mcp:diagnostic",
      }) },
      Grant: { find: async () => ({ getResourceScope: () => providerScopes }) },
    },
    createRequestHandler: () => async (mcpRequest: { aurayMcp?: { scopes: string[] } }, handlerResponse: Response, parsedBody: unknown) => {
      handlerCalls += 1;
      if (handlerGate) { handlerStarted(); await handlerGate; }
      sdkBody = parsedBody;
      requestScopes = mcpRequest.aurayMcp?.scopes ?? [];
      handlerResponse.status(200).json({ accepted: true });
    },
  });

  await (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest() as never, response as never);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(sdkBody, body);
  assert.deepEqual(response.payload, { accepted: true });

  let finishHandler!: () => void;
  let startedHandler!: () => void;
  const handlerStartedPromise = new Promise<void>((resolve) => { startedHandler = resolve; });
  handlerStarted = startedHandler;
  handlerGate = new Promise<void>((resolve) => { finishHandler = resolve; });
  const disconnectedResponse = new Response();
  const disconnectedRequest = (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest() as never, disconnectedResponse as never);
  await handlerStartedPromise;
  disconnectedResponse.destroyed = true;
  disconnectedResponse.emit("close");
  assert.equal(activeRequests(), 1);
  finishHandler();
  await disconnectedRequest;
  handlerGate = undefined;
  handlerStarted = () => undefined;
  assert.equal(activeRequests(), 0);

  let releaseBody!: () => void;
  let bodyReadStarted!: () => void;
  const bodyRead = new Promise<void>((resolve) => { bodyReadStarted = resolve; });
  const waitingForBody: AsyncIterable<string> = (async function* () {
    bodyReadStarted();
    await new Promise<void>((resolve) => { releaseBody = resolve; });
    yield JSON.stringify(body);
  })();
  const inFlightResponse = new Response();
  const handlerCallsBeforeRevocation = handlerCalls;
  const inFlight = (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest(undefined, waitingForBody) as never, inFlightResponse as never);
  await bodyRead;
  grant.revoked_at = new Date();
  releaseBody();
  await inFlight;
  assert.equal(inFlightResponse.statusCode, 403);
  assert.equal((inFlightResponse.payload as { error: { code: string } }).error.code, "MCP_ACCESS_DISABLED");
  assert.equal(handlerCalls, handlerCallsBeforeRevocation);
  assert.equal(markGrantUsedCalls, 2);

  grant.revoked_at = null;
  grant.access_enabled = false;
  const disabledResponse = new Response();
  await (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest() as never, disabledResponse as never);
  assert.equal(disabledResponse.statusCode, 403);
  assert.equal((disabledResponse.payload as { error: { code: string } }).error.code, "MCP_ACCESS_DISABLED");

  grant.access_enabled = true;
  Object.assign(service, { provider: { AccessToken: { find: async () => ({ isExpired: false, aud: "https://other.example.test/mcp", grantId: "grant-id", clientId: "client-id", scope: "mcp:diagnostic" }) }, Grant: { find: async () => ({ getResourceScope: () => providerScopes }) } } });
  const wrongAudienceResponse = new Response();
  await (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest() as never, wrongAudienceResponse as never);
  assert.equal(wrongAudienceResponse.statusCode, 401);
  assert.equal((wrongAudienceResponse.payload as { error: { code: string } }).error.code, "TOKEN_INVALID");
  assert.match(wrongAudienceResponse.headers.get("www-authenticate") ?? "", /error="invalid_token"/);

  Object.assign(service, { provider: { AccessToken: { find: async () => undefined }, Grant: { find: async () => undefined } } });
  const missingCredentialsResponse = new Response();
  await (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest("") as never, missingCredentialsResponse as never);
  assert.equal(missingCredentialsResponse.statusCode, 401);
  assert.match(missingCredentialsResponse.headers.get("www-authenticate") ?? "", /^Bearer resource_metadata=/);
  assert.doesNotMatch(missingCredentialsResponse.headers.get("www-authenticate") ?? "", /invalid_token/);

  Object.assign(service, { provider: { AccessToken: { find: async () => ({ isExpired: true }) }, Grant: { find: async () => undefined } } });
  const expiredTokenResponse = new Response();
  await (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest() as never, expiredTokenResponse as never);
  assert.equal(expiredTokenResponse.statusCode, 401);
  assert.match(expiredTokenResponse.headers.get("www-authenticate") ?? "", /error="invalid_token"/);

  const insufficientResponse = new Response();
  providerScopes = "analytics:read";
  Object.assign(service, { provider: { AccessToken: { find: async () => ({ isExpired: false, aud: resource.href, grantId: "grant-id", clientId: "client-id", scope: "analytics:read" }) }, Grant: { find: async () => ({ getResourceScope: () => providerScopes }) } } });
  grant.scopes = ["analytics:read"];
  await (service as unknown as { handleMcp(request: never, response: never): Promise<void> }).handleMcp(makeRequest() as never, insufficientResponse as never);
  assert.equal(insufficientResponse.statusCode, 200);
  assert.deepEqual(requestScopes, ["analytics:read"]);
});

test("MCP runtime requires exact HTTPS resource and issuer URIs plus key material", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const signingJwk = { ...(privateKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "runtime-test-key" };
  const env = {
    MCP_ENABLED: "true",
    DATABASE_URL: "postgresql://auray:secret@db.example.test/auray",
    MCP_RESOURCE_URI: "https://api.example.test/mcp",
    MCP_OAUTH_ISSUER: "https://api.example.test/oauth",
    MCP_OAUTH_JWKS: JSON.stringify({ keys: [signingJwk] }),
    MCP_COOKIE_KEYS: Buffer.alloc(32, 9).toString("base64url"),
    ADMIN_AUTH_ORIGIN: "https://admin.example.test",
  } as NodeJS.ProcessEnv;
  assert.equal(validateEnvironment(env).mcpEnabled, true);
  assert.throws(() => validateEnvironment({ ...env, MCP_RESOURCE_URI: "https://api.example.test/mcp/" }), /MCP_RESOURCE_URI/);
  assert.throws(() => validateEnvironment({ ...env, MCP_ENABLED: "yes" }), /MCP_ENABLED/);
  for (const issuerPath of ["/mcp", "/mcp/oauth", "/v1", "/v1/oauth", "/health", "/ready", "/.well-known/oauth-protected-resource/mcp"]) {
    assert.throws(() => validateEnvironment({ ...env, MCP_OAUTH_ISSUER: `https://api.example.test${issuerPath}` }), /must not overlap/);
  }
  const routes = loadMcpRouteConfiguration({ ...env, MCP_OAUTH_ISSUER: "https://api.example.test/oauth" });
  assert.deepEqual(routes?.jsonParserExclusions, ["/mcp", "/.well-known/oauth-protected-resource/mcp", "/oauth"]);
});

test("disabled MCP ignores invalid MCP settings and contributes no parser or mounted routes", async (context) => {
  const variables = ["MCP_ENABLED", "MCP_RESOURCE_URI", "MCP_OAUTH_ISSUER", "MCP_OAUTH_JWKS", "MCP_COOKIE_KEYS", "ADMIN_AUTH_ORIGIN"] as const;
  const previous = Object.fromEntries(variables.map((key) => [key, process.env[key]]));
  context.after(() => { for (const key of variables) { const value = previous[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  process.env.MCP_ENABLED = "false";
  process.env.MCP_RESOURCE_URI = "not a URI";
  process.env.MCP_OAUTH_ISSUER = "https://api.example.test/v1";
  process.env.MCP_OAUTH_JWKS = "invalid private key settings";
  process.env.MCP_COOKIE_KEYS = "invalid";
  process.env.ADMIN_AUTH_ORIGIN = "not an origin";
  assert.equal(loadMcpRouteConfiguration(process.env), null);
  assert.equal(validateEnvironment(process.env).mcpEnabled, false);
  const service = new McpService({ hasDatabase: () => false } as unknown as McpPersistenceService, {} as AdminAuthService);
  const paths: string[] = [];
  service.mount({ get: (path) => { paths.push(path); }, use: (path) => { paths.push(path); } } as unknown as McpHttpApp);
  assert.deepEqual(paths, []);
});

test("OAuth provider initialization errors omit private signing JWK material", async (context) => {
  const variables = ["MCP_ENABLED", "MCP_RESOURCE_URI", "MCP_OAUTH_ISSUER", "MCP_OAUTH_JWKS", "MCP_COOKIE_KEYS", "ADMIN_AUTH_ORIGIN"] as const;
  const previous = Object.fromEntries(variables.map((key) => [key, process.env[key]]));
  context.after(() => { for (const key of variables) { const value = previous[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateJwk = privateKey.export({ format: "jwk" }) as Record<string, unknown>;
  process.env.MCP_ENABLED = "true";
  process.env.MCP_RESOURCE_URI = "https://api.example.test/mcp";
  process.env.MCP_OAUTH_ISSUER = "https://api.example.test/oauth";
  process.env.MCP_OAUTH_JWKS = JSON.stringify({ keys: [{ ...privateJwk, kid: "bad-key", alg: "RS256", use: "sig", key_ops: ["encrypt"] }] });
  process.env.MCP_COOKIE_KEYS = Buffer.alloc(32, 4).toString("base64url");
  process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.test";
  let failure: unknown;
  try { new McpService({ hasDatabase: () => true, oidcAdapter: () => ({}) } as unknown as McpPersistenceService, {} as AdminAuthService); }
  catch (error) { failure = error; }
  assert.ok(failure instanceof Error);
  assert.match(failure.message, /provider initialization failed/);
  assert.equal(JSON.stringify(failure).includes(String(privateJwk.d)), false);
  assert.equal((failure as Error & { cause?: unknown }).cause, undefined);
});

test("global access and denial persistence roll back when their audit insert fails", async () => {
  for (const operation of ["access", "denial"] as const) {
    const statements: string[] = [];
    const connection = {
      query: async (sql: string) => {
        statements.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
        if (sql.includes("insert into mcp_audit_events")) throw new Error("injected audit failure");
        return { rowCount: 1, rows: [] };
      },
      release: () => undefined,
    };
    const persistence = new McpPersistenceService({ connect: async () => connection } as unknown as Pool);
    if (operation === "access") {
      await assert.rejects(persistence.setOwnerAccess(false, 1), /injected audit failure/);
    } else {
      await assert.rejects(persistence.saveDeniedInteraction("interaction-uid", { jti: "interaction-uid", kind: "Interaction" }, 60), /injected audit failure/);
    }
    assert.equal(statements[0], "begin");
    assert.ok(statements.some((statement) => statement.startsWith(operation === "access" ? "update mcp_owner_settings" : "insert into mcp_oauth_records")));
    if (operation === "access") assert.ok(statements.some((statement) => statement === "select * from"));
    assert.ok(statements.some((statement) => statement.startsWith("insert into mcp_audit_events")));
    assert.equal(statements.at(-1), "rollback");
  }
});

test("disabling the owner write gate invalidates unexecuted actions and rolls back on audit failure", async () => {
  const statements: string[] = [];
  const connection = {
    query: async (sql: string) => {
      statements.push(sql.trim().split(/\s+/).slice(0, 4).join(" "));
      if (sql.includes("update mcp_owner_settings")) return { rowCount: 1, rows: [{ write_generation: 2 }] };
      if (sql.includes("select * from mcp_actions")) return { rowCount: 1, rows: [{ id: "action-id", integration_id: "integration-id", oauth_client_id: "oauth-client", capability: "create_product_draft" }] };
      if (sql.includes("insert into mcp_audit_events")) throw new Error("injected audit failure");
      return { rowCount: 1, rows: [] };
    },
    release: () => undefined,
  };
  const persistence = new McpPersistenceService({ connect: async () => connection } as unknown as Pool);
  await assert.rejects(persistence.setOwnerWriteGate(false, 1), /injected audit failure/);
  assert.equal(statements[0], "begin");
  assert.ok(statements.some((statement) => statement.startsWith("update mcp_owner_settings set writes_enabled")));
  assert.ok(statements.some((statement) => statement === "select * from mcp_actions"));
  assert.ok(statements.some((statement) => statement.startsWith("update mcp_actions set status='revoked'")));
  assert.equal(statements.at(-1), "rollback");
});

test("expired action cleanup retains idempotency identities while purging normalized arguments", async () => {
  const statements: string[] = [];
  const connection = {
    query: async (sql: string) => { statements.push(sql); return { rowCount: 1, rows: [] }; },
    release: () => undefined,
  };
  const persistence = new McpPersistenceService({ connect: async () => connection } as unknown as Pool);
  await persistence.cleanupExpiredActions();
  assert.equal(statements[0], "begin");
  assert.match(statements[1] ?? "", /status='expired'.*normalized_arguments=null/s);
  assert.match(statements[1] ?? "", /insert into mcp_action_events/);
  assert.match(statements[2] ?? "", /normalized_arguments=null/);
  assert.match(statements[2] ?? "", /interval '90 days'/);
  assert.equal(statements.some((statement) => /delete\s+from\s+mcp_actions/i.test(statement)), false);
  assert.equal(statements.at(-1), "commit");
});

test("action proposal stores owner, grant and write-gate generations in their matching columns", async () => {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const action = { id: "123e4567-e89b-12d3-a456-426614174000", status: "pending" };
  const connection = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      if (sql.includes("select s.access_enabled")) return { rowCount: 1, rows: [{
        access_enabled: true, authorization_generation: 2, writes_enabled: true, write_generation: 3,
        client_id: "https://agent.example.test/client", client_revoked_at: null,
        grant_version: 1, grant_scopes: ["catalogue:write"], grant_revoked_at: null,
      }] };
      if (sql.includes("insert into mcp_actions")) return { rowCount: 1, rows: [action] };
      return { rowCount: 1, rows: [] };
    },
    release: () => undefined,
  };
  const persistence = new McpPersistenceService({ connect: async () => connection } as unknown as Pool);
  const proposal = {
    ownerAdminId: 1, integrationId: "123e4567-e89b-12d3-a456-426614174001", oauthClientId: "https://agent.example.test/client",
    capability: "create_product_draft", schemaVersion: 1, normalizedArguments: { name: "Draft" }, requestDigest: "a".repeat(64),
    idempotencyKey: "request-key-0123456789", operationTarget: "create_product_draft:new", expectedState: {},
    requiredScopes: ["catalogue:write"], grantVersion: 1, ownerAccessGeneration: 2, writeGateGeneration: 3,
    risk: "routine" as const, expiresAt: new Date(Date.now() + 60_000),
  };
  const result = await persistence.createActionProposal(proposal);
  assert.equal(result.replayed, false);
  const insert = statements.find(({ sql }) => sql.includes("insert into mcp_actions"));
  assert.ok(insert);
  assert.match(insert.sql, /grant_version,owner_access_generation,write_gate_generation,risk,status,authorization_basis,expires_at/);
  assert.deepEqual(insert.values.slice(11, 15), [1, 2, 3, "routine"]);
  assert.equal(statements.at(-1)?.sql, "commit");
});

test("execution locks and rechecks owner and write generations before claiming the action", async () => {
  const statements: string[] = [];
  let writeEnabled = true;
  let accessTokenExists = true;
  const action = {
    id: "123e4567-e89b-12d3-a456-426614174000", owner_admin_id: 1,
    integration_id: "123e4567-e89b-12d3-a456-426614174001", oauth_client_id: "https://agent.example.test/client",
    capability: "create_product_draft", schema_version: 1, normalized_arguments: { name: "Draft" }, request_digest: "a".repeat(64),
    idempotency_key: "request-key-0123456789", operation_target: "create_product_draft:new", expected_state: {},
    required_scopes: ["catalogue:write"], grant_version: 1, owner_access_generation: 2, write_gate_generation: 3,
    risk: "routine", status: "pending", approval_owner_admin_id: null, approved_at: null, verification_evidence: null,
    expires_at: new Date(Date.now() + 60_000), execution_started_at: null, execution_finished_at: null, outcome: null,
    safe_result: null, safe_failure_code: null, provider_intent_reference: null, audit_correlation_id: "123e4567-e89b-12d3-a456-426614174002",
    created_at: new Date(), updated_at: new Date(),
  };
  const transaction = { kind: "postgres", handle: { query: async (sql: string) => {
    statements.push(sql);
    if (sql.includes("select s.access_enabled")) return { rows: [{
      access_enabled: true, authorization_generation: 2, writes_enabled: writeEnabled, write_generation: 3,
      client_id: action.oauth_client_id, client_revoked_at: null, grant_version: 1,
      grant_scopes: ["catalogue:write"], grant_revoked_at: null, provider_grant_id: "provider-grant", owner_admin_id: 1,
    }], rowCount: 1 };
    if (sql.includes("model='Grant'")) return { rows: [{
      payload: { clientId: action.oauth_client_id, resources: { "https://api.example.test/mcp": "catalogue:write" } }, valid: true,
    }], rowCount: 1 };
    if (sql.includes("model='AccessToken'") && sql.includes("select payload")) return { rows: accessTokenExists ? [{ payload: { clientId: action.oauth_client_id, grantId: "provider-grant", scope: "catalogue:write", aud: "https://api.example.test/mcp" }, valid: true }] : [], rowCount: accessTokenExists ? 1 : 0 };
    if (sql.includes("model='AccessToken'")) return { rows: accessTokenExists ? [{ valid: true }] : [], rowCount: accessTokenExists ? 1 : 0 };
    if (sql.includes("select expires_at>clock_timestamp()")) return { rows: [{ valid: true }], rowCount: 1 };
    if (sql.includes("select * from mcp_actions")) return { rows: [action], rowCount: 1 };
    if (sql.includes("update mcp_actions set status='executing'")) return { rows: [{ ...action, status: "executing" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  } } };
  const persistence = new McpPersistenceService({} as Pool);
  const identity = { actionId: action.id, integrationId: action.integration_id, oauthClientId: action.oauth_client_id, scopes: ["catalogue:write"], accessTokenRecordId: "a".repeat(64), providerGrantId: "provider-grant", providerGrantRecordId: oidcRecordLookupKey("provider-grant"), resourceAudience: "https://api.example.test/mcp" };
  const executing = await persistence.beginActionExecution(transaction as never, identity);
  assert.equal(executing.status, "executing");
  assert.match(statements[0]!, /pg_advisory_xact_lock/);
  assert.match(statements[1]!, /s\.write_generation/);
  assert.match(statements[2]!, /model='Grant'.*for update/s);
  assert.ok(statements.indexOf(statements.find((sql) => sql.includes("model='AccessToken'") && sql.includes("select payload"))!) < statements.findIndex((sql) => sql.includes("select * from mcp_actions")));

  writeEnabled = false;
  const deniedStatements: string[] = [];
  transaction.handle.query = async (sql: string) => {
    deniedStatements.push(sql);
    if (sql.includes("select s.access_enabled")) return { rows: [{
      access_enabled: true, authorization_generation: 2, writes_enabled: false, write_generation: 3,
      client_id: action.oauth_client_id, client_revoked_at: null, grant_version: 1,
      grant_scopes: ["catalogue:write"], grant_revoked_at: null, owner_admin_id: 1,
    }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  await assert.rejects(persistence.beginActionExecution(transaction as never, identity));
  assert.equal(deniedStatements.some((sql) => sql.includes("select * from mcp_actions")), false);

  writeEnabled = true;
  accessTokenExists = false;
  const revokedStatements: string[] = [];
  transaction.handle.query = async (sql: string) => {
    revokedStatements.push(sql);
    if (sql.includes("select s.access_enabled")) return { rows: [{
      access_enabled: true, authorization_generation: 2, writes_enabled: true, write_generation: 3,
      client_id: action.oauth_client_id, client_revoked_at: null, grant_version: 1,
      grant_scopes: ["catalogue:write"], grant_revoked_at: null, owner_admin_id: 1, provider_grant_id: "provider-grant",
    }], rowCount: 1 };
    if (sql.includes("model='Grant'")) return { rows: [{
      payload: { clientId: action.oauth_client_id, resources: { "https://api.example.test/mcp": "catalogue:write" } }, valid: true,
    }], rowCount: 1 };
    if (sql.includes("from mcp_oauth_records")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  };
  await assert.rejects(persistence.beginActionExecution(transaction as never, identity), (error: unknown) =>
    error instanceof Error && "getResponse" in error && (error as { getResponse(): { code?: string } }).getResponse().code === "MCP_ACTION_ACCESS_TOKEN_INVALID");
  assert.equal(revokedStatements.some((sql) => sql.includes("select * from mcp_actions")), false);
});

test("consent approval compensation uses the existing client lock", async () => {
  const interaction = {
    uid: "interaction_uid_approval",
    exp: Math.floor(Date.now() / 1000) + 300,
    params: { client_id: "https://agent.example.test/client", redirect_uri: "http://127.0.0.1:43123/callback", code_challenge_method: "S256", scope: "mcp:diagnostic" },
    prompt: { name: "consent" }, session: null, returnTo: "https://api.example.test/oauth/resume", result: undefined,
    save: async () => interaction.uid,
  };
  class Grant {
    resources: Record<string, string> = {};
    rejected: { resources: Record<string, string> } = { resources: {} };
    constructor() {}
    getResourceScope(resource: string) { return this.resources[resource] ?? ""; }
    getRejectedResourceScope(resource: string) { return this.rejected.resources[resource] ?? ""; }
    async save() { return "provider-grant-id"; }
    static async find() { return undefined; }
  }
  let locked = false;
  let compensationCalls = 0;
  const persistence = {
    ownerAccessEnabled: async () => true,
    writeGateState: async () => ({ enabled: false, generation: 1 }),
    registeredRedirects: async () => ({ redirect_uris: [interaction.params.redirect_uri], revoked_at: null }),
    clientForConsent: async () => ({ client_name: "Test agent", revoked_at: null }),
    activeClientRecord: async () => "00000000-0000-4000-8000-000000000001",
    withClientMutationLock: async (_id: string, operation: () => Promise<unknown>) => { locked = true; try { return await operation(); } finally { locked = false; } },
    saveGrantLocked: async () => undefined,
    audit: async () => { throw new Error("injected audit failure"); },
    revokeClientLocked: async () => { assert.equal(locked, true); compensationCalls += 1; },
    revokeClient: async () => { assert.fail("compensation must not reacquire the client lock"); },
  } as unknown as McpPersistenceService;
  const service = Object.create(McpService.prototype) as McpService;
  Object.assign(service, {
    deploymentEnabled: true,
    resource: new URL("https://api.example.test/mcp"),
    issuer: new URL("https://api.example.test/oauth"),
    adminAuth: { authenticate: async () => ({ adminId: 1 }), verifyFreshOwner: async () => true },
    persistence,
    provider: { Interaction: { find: async () => interaction }, Grant },
  });
  await assert.rejects(service.completeInteraction({ headers: {} } as never, {
    uid: interaction.uid, approve: true, scopes: ["mcp:diagnostic"], password: "owner-password", code: "123456",
  }), /injected audit failure/);
  assert.equal(compensationCalls, 1);
});
