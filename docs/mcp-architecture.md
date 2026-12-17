# Auray MCP architecture and capability boundary

**Status:** COD-491 implements the transport and owner-authorization foundation. COD-492 exposes the approved business read tools and diagnostic tool. COD-493 adds 15 typed write capability contracts and domain adapters. COD-494 adds durable action/idempotency persistence, a shared execution coordinator, owner approval/status/activity routes and UI, a separate write gate, explicit delegated conversational execution consent and atomic database-only execution for 14 supported capabilities. External write access defaults off and requires deployment configuration, an explicit capability allowlist, an enabled owner gate, and granted OAuth scopes. Isolated PostgreSQL tests cover concurrent one-use execution and provider revocation ordering. Refund initiation remains blocked pending approved high-impact policy and durable provider-intent coordination. This branch is under review and has not been deployed. CIMD/DCR interoperability remains COD-495 work.
**Research checked:** 2026-12-16. Client support changes; recheck official documentation and test exact versions before rollout.

## Recommendation

Host the MCP transport and authorization adapter as a dedicated NestJS module inside `apps/api`, in the existing modular monolith. It should call only explicit application-service methods and read projections from the existing analytics, catalogue, commerce, customer, inventory and settings modules. It must not import the database module, issue SQL, receive provider credentials, or use the Admin BFF as an agent identity. The API remains the sole authority for business rules and persistence.

This keeps transaction, payment, inventory, refund and reporting rules at their existing boundary and avoids a second service-to-service identity protocol. Restrict module imports and use a typed capability adapter so the MCP module cannot call arbitrary providers or data access. The process still shares the API runtime and database credentials; this provides code and capability boundaries, not a separate process-level blast-radius boundary.

## COD-491 as-built foundation

- `apps/api/src/mcp` hosts Streamable HTTP at `/mcp` and the OAuth authorization server. The pinned official MCP SDK v2 packages target protocol `2026-07-28`. It exposes `diagnostic_ping`, scoped business read tools, `get_action_status`, and only the business write tools enabled by deployment configuration, owner gate and OAuth scopes. No write tool is available by default.
- `oidc-provider` is pinned at 9.16.1 with authorization code, required S256 PKCE, RFC 8707 resource indicators, opaque access tokens and rotating refresh tokens. OAuth state and consume/replay checks use the PostgreSQL adapter and migration `0030_mcp_foundation`; record lookup keys (including opaque bearer token IDs) are SHA-256 indexed and are not stored as raw bearer values. Expired protocol records are cleaned hourly.
- The authorization-server discovery document uses the path-aware RFC 8414 URL for the configured issuer. The protected-resource metadata publishes the exact `/mcp` resource URI. Deployment issuer/resource URIs must be HTTPS, exact, path-qualified, and must not end in `/`.
- Client registration is owner-managed pre-registration only. Client ID metadata documents and dynamic client registration are off because the targeted MCP revision and the provider's experimental CIMD draft do not yet match. Owner registration does not grant access.
- Registration inserts the Auray client, provider Client metadata and audit event in one PostgreSQL transaction. Provider Client rows are insert-only; duplicate IDs fail without overwriting existing metadata. Authorization resource indicators accept only the one configured MCP resource and unsupported values fail at the authorization server with `invalid_target`.
- Owner access defaults off in the database and is independently gated by `MCP_ENABLED`. Enabling access and approving a connection require an authenticated Admin session, BFF CSRF/Origin checks, password and TOTP verification. Each OAuth request is bound to a registered client and exact redirect URI; only literal `127.0.0.1` or `[::1]` native loopback port variation is accepted.
- Per-client PostgreSQL advisory locks serialize approval, scope reduction and revocation. Scope reduction commits the narrower Auray grant before mirroring it to `oidc-provider`; a provider or audit failure revokes the integration. Refresh-token reuse revokes the provider grant and token family, synchronizes the durable Auray grant, and the protected-request gate requires both grant records and both scope sets to remain valid. Invalid or expired bearer tokens return a Bearer `invalid_token` challenge; missing credentials receive the resource-metadata challenge.
- Each protected request checks the opaque token, exact resource audience, live client/grant state, global owner access, and current grant scopes. `diagnostic_ping` requires `mcp:diagnostic`; each business tool requires its mapped scope and is omitted from discovery without that scope. Write tools additionally require the deployment flag, an explicitly allowlisted capability and the durable owner write gate. Images remain owner-managed in Admin.
- The implementation uses a narrow PostgreSQL OAuth adapter for protocol state and MCP persistence for owner-managed clients, grants and redacted authorization audit events. It does not forward Admin cookies or BFF credentials to MCP clients. Broader capability work must use typed application-service boundaries and preserve the existing domain rules.

## COD-494 shared execution and current capability status

`apps/api/src/mcp/mcp-write-capabilities.ts` defines strict schemas, required scopes, risk classes, expected-state requirements, external-availability policy and normalized operation identities for all 15 approved capabilities. A Nest execution coordinator and request-scoped write registry require the deployment flag, explicit allowlist, durable owner write gate and current OAuth scopes. The owner gate and deployment flag default off. Fresh consent exposes supported allowlisted write scopes only when the deployment flag and owner gate are active.

Catalogue, inventory, fulfilment, delivery and settings writes use service-owned audit events with integration/client/request attribution and no fabricated Admin ID. Entry/result callbacks enlist the authorization lock, action state, durable result and domain mutation in the service transaction. Product, category, variant and stock revisions are database-maintained by migration `0031_mcp_write_revisions.sql`; triggers also advance related product/category revisions when catalogue relationships or media change. Existing Admin endpoints remain on their service paths. Product publication requires ready image evidence, and image upload/signing remains owner-only through Admin.

Fourteen capabilities are externally executable only behind the shared coordinator and all runtime gates. Thirteen catalogue, inventory, fulfilment, delivery and settings adapters reuse existing domain services, while customer correction now accepts trusted stored owner-approval evidence and participates in its existing transaction. Sensitive actions remain proposals until a fresh password/TOTP verified owner approves or rejects the immutable stored action. Refund initiation is the one capability that remains externally blocked because high-impact limits and service-owned provider-intent acceptance, dispatch and reconciliation coordination are unresolved.

Migrations `0032_mcp_action_execution.sql`, `0033_mcp_action_gate_generation.sql`, and `0034_mcp_write_gate.sql` provide durable actions, authorization generations and the owner-controlled write gate. The coordinator preserves idempotency identities after purging expired normalized arguments. Owner approval and action history are available through the authenticated `/mcp` workspace and `/mcp/approvals/{actionId}` route. PostgreSQL integration evidence verifies the owner activity projection, one-use concurrent execution, and provider revocation ordering in both commit orders. The action-result and domain mutation share the domain service's transaction. Do not deploy or enable production write access from this branch. CIMD/DCR remain disabled; do not claim compatibility with clients that require them.

| Placement | Isolation | Deployment / resources | Integration cost | Decision |
|---|---|---|---|---|
| MCP module in `apps/api` | Shares the API process; module/import boundaries and an explicit service adapter are required. A process compromise is not isolated from API credentials. | Reuses API image, health, TLS and existing network; smallest additional resource cost. | Direct typed calls preserve actor context and avoid internal HTTP credentials or duplicate business contracts. | **Recommend** for the current modular monolith, with the boundary described above. |
| Standalone `apps/mcp` | Stronger process isolation is possible if it has no database, Bachs, SendByte or R2 secrets. | New image/service, resource budget, hostname/routing, health, rollout and kill switch. | Requires a private API contract plus short-lived workload identity and authorization propagation; it cannot call owner endpoints using BFF keys or cookies. | Reconsider only if a concrete isolation or independent scaling requirement justifies the added API and operations work. |
| External MCP gateway / provider-specific app | Could centralize policy, but adds another trusted principal and possible client-specific behavior. | New provider/service and external availability dependency. | Duplicates or proxies Auray authorization and complicates owner attribution. | Not recommended absent a concrete approved requirement. |

## Protocol and runtime

- **Runtime/SDK:** Node.js 24, TypeScript and the official MCP TypeScript SDK v2 packages (`@modelcontextprotocol/server` and `@modelcontextprotocol/node`), pinned in `apps/api/package.json` for COD-491.
- **Protocol:** Target the current MCP revision `2026-07-28`. It uses a stateless HTTP request model; the Streamable HTTP endpoint receives individual POST requests and does not use the old protocol session ID or GET event stream. Keep legacy `2025-11-25` compatibility only if the selected SDK and target clients support it without weakening controls; verify with interoperability tests before claiming it. The current SDK docs say its HTTP handler also serves 2025-era clients statelessly by default, but that claim must be confirmed against the pinned version and real clients.
- **Transport:** Remote Streamable HTTP over HTTPS at `/mcp`, with explicit Host and Origin validation, OAuth bearer validation, request size/time limits and rate limits. Validate the protocol-version-specific `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers against the request envelope. No production stdio endpoint. The canonical OAuth resource URI must match the deployed MCP endpoint exactly.
- **Development:** Run the existing API dev command and mount the module on loopback; use synthetic/test records and a test OAuth issuer/key set. Local-only clients may use stdio only for isolated SDK tests, never as a production bypass. Do not copy production credentials into local MCP configuration.
- **Discovery:** Register a small, stable tool set at server creation. `tools/list` must expose only the documented tools and descriptions; invocation revalidates auth, scope, global state and input schema. No arbitrary URL, SQL, shell, HTTP-forwarding, filesystem or storage tools. No custom MCP Apps UI is required; structured text/JSON outputs work across clients.
- **Lifecycle:** authenticate request → validate protocol envelope and Origin/Host → check global access gate → validate token issuer, audience, expiry and live integration/grant state → validate tool name/schema/scope → call one typed API service → redact/bound result → record attributable audit → return result. Sensitive writes create a durable pending action. Eligible actions execute under explicitly owner-granted delegation, while customer association corrections and non-delegated proposals require independent owner approval.
- **API boundary:** In-process typed calls to existing Nest application services. Pass a typed actor context `{ownerId, integrationId, clientId, scopes, requestId}` for authorization and audit. No direct SQL or `DATABASE_POOL`/Drizzle injection in the MCP module. The application service must continue to own state validation, payment/refund eligibility, money, stock and transaction behavior.
- **Current execution boundary:** MCP reads continue through the existing authenticated transport. Fourteen writes use a typed integration actor and shared action coordinator when explicitly allowlisted and when both deployment and owner gates are enabled. Eligible sensitive proposals can execute under explicitly granted delegation or use the Admin alternative with fresh owner verification. Service transaction-entry/result callbacks lock and recheck authorization, consume the action and persist the actual safe result with the database mutation. Isolated PostgreSQL tests cover delegated claims, one-use execution and provider-grant revocation ordering. Refund initiation stays blocked.
- **Errors:** Return stable, non-sensitive tool errors (`INVALID_ARGUMENT`, `NOT_AUTHORIZED`, `NOT_FOUND`, `CONFLICT_STALE_STATE`, `CONFIRMATION_REQUIRED`, `ACTION_EXPIRED`, `RATE_LIMITED`, `TEMPORARY_UNAVAILABLE`, `OUTCOME_UNKNOWN`). Do not expose SQL, provider payloads, tokens, stack traces or whether an unauthorized identifier exists. Preserve a correlation ID for owner support and audit. A timed-out mutation is `OUTCOME_UNKNOWN`, never success and never automatically retried.
- **Health:** Keep process health separate from database readiness, MCP transport availability, owner global enablement and write enablement. A health response must not reveal clients, tool results or secrets. Owner-disabled access can remain healthy while returning a clear authorization-disabled response to MCP calls. Global disable blocks every call before tool execution, but does not disable ordinary Admin/storefront/API behavior.
- **Logging:** Structured, allowlisted metadata only: request/correlation ID, client and integration IDs, tool, outcome class, duration and byte count. Redact authorization headers, access/refresh tokens, OAuth codes, approval handles, arguments containing personal data, notes and provider responses. Keep business audit records separate from operational request logs.

## Authorization and owner identity

Use an Auray-controlled OAuth authorization server and MCP resource-server validation within the API. The owner remains the single resource owner and signs in through the existing Admin authentication flow (password plus TOTP), then reviews the client and requested scopes on an owner-controlled consent page. OAuth never turns an agent into an Admin BFF client.

| Authorization option | Benefit | Cost / risk | Recommendation |
|---|---|---|---|
| Reuse Admin cookie, BFF key or signed proxy identity | No OAuth implementation. | Violates the owner decision and MCP resource-server boundary; grants the broad owner session and is not a client-specific, revocable grant. | Reject. |
| `oidc-provider` in the API | Maintained Node.js OAuth/OIDC authorization-server library with discovery, authorization code, PKCE, RFC 8707 resource indicators, RFC 7009 revocation, refresh-token rotation and DCR. Its current v9 line receives security fixes, bug fixes and features; current release checked was 9.16.1 (2026-12-07), MIT licensed. | Requires a custom PostgreSQL adapter; the library's built-in adapter is in-memory. Owner login/consent and live Auray grant/global-disable checks also require integration. CIMD is experimental Draft 03 and must be checked against the deployed MCP revision. | **Recommend** as the OAuth protocol engine, subject to a reviewed PostgreSQL adapter and MCP conformance evidence. Do not add it until a separate implementation change is approved. |
| `@node-oauth/oauth2-server` | Maintained Node.js OAuth 2 library; its official feature list documents authorization code, PKCE and pluggable persistence. | The documented feature set does not establish OAuth AS discovery, RFC 8707 resource indicators or CIMD; adding those would require more Auray-owned protocol implementation. | Not selected; it leaves more of the MCP authorization contract to implement. |
| External managed OAuth/identity provider | May reduce protocol implementation burden. | Adds a provider, owner identity linking, secrets/availability and consent integration; none is approved or configured. | Not part of the approved direction; revisit only with owner approval if the selected library cannot meet conformance requirements. |

### OAuth library assessment

The recommendation is [`oidc-provider`](https://github.com/panva/node-oidc-provider), currently v9.16.1 at the date above. Its official feature list covers OAuth/OIDC discovery and RFC 8414 metadata, PKCE, RFC 8707 resource indicators, DCR and token revocation. Public clients use `token_endpoint_auth_method=none`; the authorization-code flow and PKCE must be configured as required. Refresh-token rotation is configurable. It mounts into existing Node HTTP frameworks, which fits the API's Express-based Nest host, but the exact integration remains an implementation verification item. The project publishes its MIT license and states that v9.x receives security fixes, bug fixes and new features.

Persistence is the main integration gap: the package's default adapter is in-memory and its documented extension point is a custom model adapter; no maintained official PostgreSQL adapter was found. Implement a dedicated PostgreSQL adapter for OAuth protocol records and verify uniqueness, expiry, rotation, revocation and multi-process behavior. Do not reuse a domain-service transaction by assumption. The library does not provide Auray owner authentication or consent; connect its authorization interaction to the existing owner session and explicit consent without forwarding the Admin cookie to the MCP client or treating a client registration as consent. The package does not declare a Node engine in the current npm metadata; Node 24 compatibility must be confirmed in the later implementation validation.

The MCP 2026-07-28 authorization guide pins CIMD Draft 00, while `oidc-provider` v9.16.1 documents experimental Draft 03 support. This is a concrete compatibility gap: do not claim built-in CIMD conformance or advertise support until an implementation review proves the behavior matches the pinned draft. Before coding, either verify an interoperable configuration or propose a narrowly scoped, reviewed compatibility extension over the library; if neither is viable, select another maintained authorization server with owner review. Keep DCR disabled by default and enable it only as a bounded compatibility fallback for verified legacy clients; it does not resolve CIMD compatibility for new clients. CIMD retrieval needs SSRF protections regardless of library. Token revocation endpoints do not replace live integration/grant checks: every MCP request must check the grant, scope and global gate so revocation takes effect promptly.

The alternative `@node-oauth/oauth2-server` documents core OAuth 2.0, PKCE and caller-supplied storage, but its official feature list does not document the required discovery, resource-indicator or CIMD support. It would leave more authorization protocol behavior to Auray and is not selected. Do not hand-roll an authorization server or token primitives.

Configure authorization code with required S256 PKCE, `state`, issuer identification, RFC 8707 resource indicators, short-lived access tokens and rotating refresh tokens. Require exact redirect URI matching except for the RFC 8252 native loopback IP exception: a registered `http://127.0.0.1:{port}/path` or `http://[::1]:{port}/path` redirect may use a different port, while scheme, literal loopback host, path, query and all other components must match exactly. Keep exact matching for every non-loopback redirect; do not extend this exception to `localhost` or other hostnames. Enforce the token audience against the exact Auray MCP resource. Prefer opaque access tokens with durable revocation state; do not put sensitive business claims in a bearer token. Refresh-token rotation must detect reuse and revoke the token family. Do not place access tokens in URLs, logs or Admin page listings.

Prefer OAuth Client ID Metadata Documents (CIMD), subject to the experimental-feature limitation above. Registration creates an untrusted client record, never an authorization grant. DCR is disabled unless a tested client needs compatibility fallback. Require owner consent before issuing any token. Treat remote client metadata retrieval as SSRF-sensitive: HTTPS only, safe DNS/IP resolution, reject loopback/private/link-local/reserved destinations, bound response and time, restrict redirects, validate metadata strictly and forward no credentials. The native loopback redirect port exception does not relax any CIMD metadata-fetch or SSRF control. Verify redirect matching and client binding with supported clients.

MCP protected-resource metadata and authorization-server metadata must follow the current MCP authorization specification. Publish `WWW-Authenticate` metadata and required-scope hints on unauthenticated calls. The owner approval page is an ordinary authenticated Admin route behind the Admin BFF and CSRF protections; browser sessions never leave the browser boundary. Do not reuse `__Host-auray-admin`, `ADMIN_BFF_KEYS`, or the signed proxy identity for agent credentials.

Fresh owner verification is required for initial grant, scope elevation, MCP re-enable and other sensitive security changes. Keep individual revoke and emergency global disable available to an authenticated owner through the protected Admin route; apply CSRF, audit, and the existing account-security step-up policy as appropriate without delaying the deny path.

Migration `0030_mcp_foundation` adds owner access settings, pre-registered clients, grants, OAuth protocol state and redacted MCP authorization audit records. OAuth record IDs are one-way hashed in storage. COD-494 migrations `0032` through `0034` add durable action proposals/idempotency, authorization generations and the owner write gate, with domain transaction hooks providing action/result and actor-attribution atomicity for database-only capabilities. Existing `admin_users`, MFA and `admin_sessions` remain the owner identity foundation.

## Proposed grant scopes

Issue only scopes selected by the owner. Scope checks occur in the MCP handler and again at the application-service boundary; a valid token alone grants no broad owner role.

| Scope | Allows |
|---|---|
| `mcp:diagnostic` | Check that the authorized MCP transport responds; no business data. |
| `analytics:read` | Period summaries, trends, product rankings and current operations, excluding customer cohort metrics unless the separate customer-analytics scope is granted. |
| `analytics:customers:read` | Customer counts and cohort fields embedded in overview/trend analytics; remains subject to `CUSTOMERS_READS_ENABLED=true`. |
| `catalogue:read` | Products, categories, variants and approved existing image metadata. |
| `catalogue:write` | Product drafts/content, category create/update and permitted variant details. |
| `inventory:read` | Variant stock/availability and inventory alerts. |
| `inventory:adjust` | Variant on-hand adjustment; `adjust_variant_stock` also requires `inventory:read` for its before/after quantity result. Never direct reservation mutation. |
| `orders:read` | Bounded order search, details and recent orders with minimized order, item and financial fields. |
| `fulfilment:read` / `fulfilment:write` | Queue/details/history and allowed state transitions. |
| `delivery:read` / `delivery:write` | Existing delivery quote/payment observations and supported updates. |
| `customers:read` | Search, profile, contact details and order history only while the existing customer-read gate is enabled. |
| `customers:financial:read` | Customer purchase history amounts, net spend and financial aggregates. |
| `actions:status` | Read the calling integration's own action state and stored result; never approve or execute it. |
| `actions:delegate` | Explicit authority for this integration to execute eligible sensitive proposals without independent owner authentication for every operation. Available only alongside explicitly granted write scopes and fresh owner-verified OAuth consent. |
| `customers:correct` | Supported order/customer association correction; sensitive and explicitly approved. |
| `refunds:read` / `refunds:initiate` | Review/refund status; eligible refund initiation subject to stronger verification. |
| `settings:read` / `settings:write` | Permitted business settings only; no credentials, auth, MFA or provider configuration. |

Refuse unknown scopes. Removing a scope blocks it on the next serialized authorization check and invalidates pending or approved-but-unexecuted actions that require it. Reauthorization may add scopes only after new owner consent.

## Admin management page

- **Route / navigation:** `/mcp`, sidebar label **MCP** under the existing Admin shell. Owner-only, same BFF/session/CSRF boundary and design tokens.
- **Server access:** the actual deployed endpoint once hosting is configured; copyable endpoint and non-secret setup snippets; separate indicators for API health, MCP availability, owner-enabled access and external write gate. One global disable control. Display no URL until the deployed origin is configured.
- **Connect an agent:** generic Streamable HTTP and OAuth setup, scopes, browser consent, disconnect/reconnect steps and troubleshooting. Add current client-specific examples only when official docs and practical tests verify them. Never put bearer credentials in examples.
- **Authorized integrations:** client name/ID, consent state, scopes, authorization and last-seen times, scope edit and revoke actions. An authorization record is not a live session indicator; do not imply a connection is active from historical activity.
- **Pending actions:** the `/mcp` workspace provides a bounded action list and `/mcp/approvals/{actionId}` provides owner-authenticated detail. It remains an alternative independent approval/rejection route and requires password/TOTP verification for decisions. Opening or refreshing is read-only. Customer correction proposals require this fresh owner verification. Refund proposals remain blocked.
- **Activity:** the workspace provides bounded authorization history and redacted proposal/execution events with integration, action, target, timestamp and outcome. Do not show tokens, raw prompts, full customer records or provider payloads.
- **Restriction and states:** explain image uploads remain manual owner work in Admin. Include loading, empty, error, disabled, expired/revoked and unauthorized states. Global disable must work even if the page fails to load (API-side setting/kill path).

Low-fidelity proposal (for owner review):

```text
Admin sidebar                      MCP
                                  Server access
                                  [API healthy] [MCP available]
                                  Owner access: [Disabled] [Enable]
                                  Owner write gate: [Off] [Enable]
                                  MCP endpoint: not configured
                                  [Copy setup]  (available after hosting)

                                  Authorized integrations
                                  Client     Scopes       Last used   Status   Manage
                                  ...

                                  Pending approvals (n)
                                  Action / exact changes / expected state / expiry
                                  [Reject] [Approve]

                                  Agent activity
                                  Time   Client   Tool   Result   Target

                                  Images are uploaded manually in Admin.
```

## Deployment proposal

**Current cloud preview:** do not assume the preview has a stable public MCP hostname, OAuth callback support, request duration, proxy header preservation or suitable database access. The preview host and its current ingress are not established by repository configuration. Before COD-495, verify its actual host capabilities and use a temporary, access-controlled deployment only if those capabilities support Streamable HTTP, public OAuth metadata/redirects, token secrecy and the owner kill switch. Do not place credentials in preview environment files or commit them.

**Future VPS:** mount `/mcp` and OAuth discovery/authorization endpoints on the configured API host or an owner-selected dedicated host through Cloudflare and Caddy TLS. The protected-resource metadata URL must identify this exact resource URI; the authorization-server metadata and consent/token endpoints must use the published issuer. Use the existing API container and private PostgreSQL network. If a dedicated hostname is chosen, explicitly route it to the API; do not add a standalone `apps/mcp` container by default. Enforce WAF/rate limits at the edge and in the API. Caddy/Cloudflare must preserve MCP routing headers and OAuth metadata paths. API readiness continues to represent API/database readiness; an MCP-specific status does not expose business data.

Implementation configuration will need a configured public MCP origin, OAuth signing/encryption key material and rotation IDs, explicit hard-off access/write gates, token lifetimes and rate/resource limits. Keep secret material in the approved deployment secret store, separate from Admin session/MFA keys; commit only variable names and safe defaults. These are proposed requirements, not existing environment variables.

Runtime gates: process/API availability, owner global MCP access, and external MCP writes are distinct. Access and writes default off. External write registration also requires the capability's external-availability flag, the deployment allowlist and granted OAuth scopes. Disable denies new work and invalidates pending approvals; rollback removes MCP routing or disables the MCP gate without disturbing storefront/Admin. No infrastructure or environment change is made in COD-494.

## Client interoperability evidence

This is a documentation check, not an interoperability test. The protocol and Streamable HTTP OAuth requirements are client-neutral, but client release surfaces and plan eligibility differ. No client is privileged and an unavailable client approval UI never weakens server confirmation.

| Client | Official documentation checked | Verified from docs | Still requires practical test / limits |
|---|---|---|---|
| ChatGPT | [Custom MCP servers](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt); [custom MCP server guide](https://developers.openai.com/api/docs/guides/custom-mcp-server) | Remote HTTPS MCP, authentication including OAuth/CIMD and configured DCR, discovered tools and write actions are documented. Current Help Center says full custom MCP connections are Business and Enterprise/Edu web; ChatGPT mobile is not supported. | Test exact authorization metadata, refresh-token behavior, connection UI and tool execution against Auray. Responses API approval controls are developer/API behavior and do not replace Auray owner approval. |
| Claude Code | [Connect Claude Code to tools via MCP](https://code.claude.com/docs/en/mcp) | Remote HTTP MCP server registration and browser OAuth are documented; OAuth tokens are managed by the client. | Test current OAuth discovery, redirect handling, Streamable HTTP revision negotiation, approval behavior and reconnect/revocation. Other Claude product surfaces have different MCP connector/API eligibility. |
| Cursor | [Cursor guide to MCP for coding agents](https://cursor.com/guides/coding-agent-mcp) | Official Cursor guide documents custom remote HTTP/SSE MCP entries and OAuth or request-header authentication. | The previously linked `docs.cursor.com/context/mcp` and `cursor.com/install-mcp` paths did not serve current MCP reference content when checked. Confirm the current configuration schema, OAuth PKCE/CIMD behavior, 2026-07-28 transport headers and server-enforced approval UX in a live Cursor release. Do not replace OAuth with static credentials for compatibility. |
| Codex | [Model Context Protocol](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) | Current OpenAI docs group ChatGPT and Codex MCP, and document remote servers plus shared configuration across ChatGPT desktop, Codex CLI and IDE extension. | Test each surface separately: their setup, auth callback, transport revision and approval UX may differ. Confirm exact remote OAuth support and no session-cookie dependency. |
| Windsurf | [Windsurf Cascade MCP documentation URL](https://docs.windsurf.com/windsurf/cascade/mcp) | The prior official MCP documentation URL currently redirects to Devin documentation, so it does not verify Windsurf's current remote transport or OAuth behavior. | Obtain a working official Windsurf reference and test current remote Streamable HTTP, OAuth, refresh, discovery and approval support before claiming compatibility. Keep it an unverified target until then. |
| Custom MCP client | [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization), [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) | The specification documents the transport and authorization contract for a compatible implementation. | Test at least two independent clients; a client claiming MCP support may implement an older transport/auth subset. Record protocol and auth versions rather than saying “works with any client.” |

Official documentation establishes feature claims only. COD-495 must record the exact client versions, account eligibility, transport/auth behavior and test evidence; a discovery document alone is not proof of interoperability.

## Delivery phases and dependencies

| Phase | Work / gate |
|---|---|
| COD-490 | Design and capability inventory. |
| COD-491 | OAuth/transport foundation, owner-managed registration and consent, MCP Admin management, persistence, migration, focused verification and deployment documentation. |
| COD-492 | Read-only tool adapters with bounded schemas and privacy projections; existing customer gate preserved. |
| COD-493 | Typed write adapters and strict capability contracts. |
| COD-494 | Shared approvals, durable idempotency, concurrency/stale-state checks and attributable action execution for 14 database-only capabilities. External writes default off. Refund initiation remains blocked. |
| COD-495 | Test official clients and deployment path; update compatibility/onboarding from observed results; owner reviews and performs acceptance. |

COD-495 remains the separate client-interoperability and deployment-validation phase. COD-494 completion does not establish provider compatibility or authorize production write activation.

## Remaining decisions before follow-on capabilities or deployment

The branch remains under review and is not deployed. COD-495 must record interoperability against supported client versions and deployment assumptions. Production activation also requires deployment configuration, owner acceptance and independently approved operational policy. Refund initiation stays blocked until approved financial limits and safe provider-intent coordination exist. No live endpoint or broad compatibility claim is made here. See [tool inventory](mcp-tool-inventory.md) and [security design](mcp-security.md).

## OAuth references

- [`oidc-provider` supported features and maintenance policy](https://github.com/panva/node-oidc-provider)
- [`oidc-provider` current changelog and release history](https://github.com/panva/node-oidc-provider/blob/main/CHANGELOG.md)
- [`oidc-provider` adapter contract and production persistence requirement](https://oidc-provider.dev/configuration/adapter/)
- [`oidc-provider` package metadata](https://www.npmjs.com/package/oidc-provider)
- [MCP client registration and CIMD/DCR behavior](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#client-registration)
- [OAuth 2.0 for Native Apps / PKCE RFC 7636](https://www.rfc-editor.org/rfc/rfc7636)
- [OAuth Resource Indicators RFC 8707](https://www.rfc-editor.org/rfc/rfc8707)

## Official protocol references

- [MCP 2026-07-28 Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [MCP security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
- [Official TypeScript SDK: HTTP serving](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/http.md)
- [Official TypeScript SDK v2 migration and 2026-07-28 support](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
# Conversational delegated execution

The owner may separately grant `actions:delegate` during the existing OAuth consent, alongside the business write scopes she chooses. Granting or elevating scopes still requires the authenticated owner consent flow and fresh password plus TOTP verification. Read-only grants never gain delegated authority implicitly. The owner can remove the scope through integration permission management or revoke the integration. Scope changes increment the grant version and invalidate outstanding proposals.

For eligible sensitive catalogue, inventory, fulfilment, delivery and public business-settings operations, the write tool stores an immutable proposal and returns its stable action ID, target, exact normalized values, captured current state when available, consequence and expiry. The agent presents that summary in its conversation. `execute_approved_action({actionId})` executes only the stored operation after checking the current delegated grant, scopes, action generations, expiry, expected state, exact token binding and transactional one-use claim. `reject_action({actionId})` rejects a proposal belonging to the same delegated integration. Neither control accepts replacement mutation values. The API records the decision source as the integration, not as independently verified owner approval. Without `actions:delegate`, sensitive actions remain pending for the authenticated Admin approval path. Routine writes retain their existing direct path.

MCP write annotations are hints. The MCP protocol asks clients to keep a human in control, while client confirmation UI varies. An ordinary bearer-authenticated request does not tell Auray whether a person clicked a confirmation control. Auray therefore treats the selected integration as an explicitly authorized delegate for the capabilities in its grant. It does not claim that delegated calls are fresh owner authentication or independently verified owner approval. The server does not rely on elicitation or client-supplied booleans as proof. This server-neutral path does not establish compatibility with any specific agent client. Customer association correction still requires fresh owner verification in Admin, refunds remain blocked, product images remain Admin uploads, and security or permission elevation keeps its current strong verification boundary.
