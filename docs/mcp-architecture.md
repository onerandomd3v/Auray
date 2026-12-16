# Auray MCP architecture proposal

**Status:** Proposed in COD-490 for owner review. This document is not implementation approval.
**Research checked:** 2026-12-16. Client support changes; recheck official documentation and test the exact clients before rollout.

## Recommendation

Host the MCP transport and authorization adapter as a dedicated NestJS module inside `apps/api`, in the existing modular monolith. It should call only explicit application-service methods and read projections from the existing analytics, catalogue, commerce, customer, inventory and settings modules. It must not import the database module, issue SQL, receive provider credentials, or use the Admin BFF as an agent identity. The API remains the sole authority for business rules and persistence.

This keeps transaction, payment, inventory, refund and reporting rules at their existing boundary and avoids a second service-to-service identity protocol. Restrict module imports and use a typed capability adapter so the MCP module cannot call arbitrary providers or data access. The process still shares the API runtime and database credentials; this provides code and capability boundaries, not a separate process-level blast-radius boundary.

| Placement | Isolation | Deployment / resources | Integration cost | Decision |
|---|---|---|---|---|
| MCP module in `apps/api` | Shares the API process; module/import boundaries and an explicit service adapter are required. A process compromise is not isolated from API credentials. | Reuses API image, health, TLS and existing network; smallest additional resource cost. | Direct typed calls preserve actor context and avoid internal HTTP credentials or duplicate business contracts. | **Recommend** for the current modular monolith, with the boundary described above. |
| Standalone `apps/mcp` | Stronger process isolation is possible if it has no database, Bachs, SendByte or R2 secrets. | New image/service, resource budget, hostname/routing, health, rollout and kill switch. | Requires a private API contract plus short-lived workload identity and authorization propagation; it cannot call owner endpoints using BFF keys or cookies. | Reconsider only if a concrete isolation or independent scaling requirement justifies the added API and operations work. |
| External MCP gateway / provider-specific app | Could centralize policy, but adds another trusted principal and possible client-specific behavior. | New provider/service and external availability dependency. | Duplicates or proxies Auray authorization and complicates owner attribution. | Not recommended absent a concrete approved requirement. |

## Protocol and runtime

- **Runtime/SDK:** Node.js 24, TypeScript and the official MCP TypeScript SDK v2 packages (`@modelcontextprotocol/server` and `@modelcontextprotocol/node`) at a reviewed, pinned version when implementation is authorized. SDK v2 is the current stable line checked for this proposal. Add no dependency in COD-490.
- **Protocol:** Target the current MCP revision `2026-07-28`. It uses a stateless HTTP request model; the Streamable HTTP endpoint receives individual POST requests and does not use the old protocol session ID or GET event stream. Keep legacy `2025-11-25` compatibility only if the selected SDK and target clients support it without weakening controls; verify with interoperability tests before claiming it. The current SDK docs say its HTTP handler also serves 2025-era clients statelessly by default, but that claim must be confirmed against the pinned version and real clients.
- **Transport:** Remote Streamable HTTP over HTTPS at `/mcp`, with explicit Host and Origin validation, OAuth bearer validation, request size/time limits and rate limits. Validate the protocol-version-specific `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers against the request envelope. No production stdio endpoint. The canonical OAuth resource URI must match the deployed MCP endpoint exactly.
- **Development:** Run the existing API dev command and mount the module on loopback; use synthetic/test records and a test OAuth issuer/key set. Local-only clients may use stdio only for isolated SDK tests, never as a production bypass. Do not copy production credentials into local MCP configuration.
- **Discovery:** Register a small, stable tool set at server creation. `tools/list` must expose only the documented tools and descriptions; invocation revalidates auth, scope, global state and input schema. No arbitrary URL, SQL, shell, HTTP-forwarding, filesystem or storage tools. No custom MCP Apps UI is required; structured text/JSON outputs work across clients.
- **Lifecycle:** authenticate request → validate protocol envelope and Origin/Host → check global access gate → validate token issuer, audience, expiry and live integration/grant state → validate tool name/schema/scope → call one typed API service → redact/bound result → record attributable audit → return result. Sensitive writes create a durable pending action; they do not mutate until the owner approves and the server verifies the binding at execution.
- **API boundary:** In-process typed calls to existing Nest application services. Pass a typed actor context `{ownerId, integrationId, clientId, scopes, requestId}` for authorization and audit. No direct SQL or `DATABASE_POOL`/Drizzle injection in the MCP module. The application service must continue to own state validation, payment/refund eligibility, money, stock and transaction behavior.
- **Current API gap:** Existing owner endpoints are protected by Admin BFF headers and an owner session; the API has no MCP integration principal, OAuth grants or per-tool scope checks. The MCP module must not call those HTTP routes with `ADMIN_BFF_KEYS`, browser cookies or a fabricated owner identity. Add a typed, narrowly scoped integration-actor authorization seam to the services before exposing tools, then keep existing owner-only routes unchanged. Several mutation services also need the version/idempotency gaps listed in the inventory closed first.
- **Errors:** Return stable, non-sensitive tool errors (`INVALID_ARGUMENT`, `NOT_AUTHORIZED`, `NOT_FOUND`, `CONFLICT_STALE_STATE`, `CONFIRMATION_REQUIRED`, `ACTION_EXPIRED`, `RATE_LIMITED`, `TEMPORARY_UNAVAILABLE`, `OUTCOME_UNKNOWN`). Do not expose SQL, provider payloads, tokens, stack traces or whether an unauthorized identifier exists. Preserve a correlation ID for owner support and audit. A timed-out mutation is `OUTCOME_UNKNOWN`, never success and never automatically retried.
- **Health:** Keep process health separate from database readiness, MCP transport availability, owner global enablement and write enablement. A health response must not reveal clients, tool results or secrets. Owner-disabled access can remain healthy while returning a clear authorization-disabled response to MCP calls. Global disable blocks every call before tool execution, but does not disable ordinary Admin/storefront/API behavior.
- **Logging:** Structured, allowlisted metadata only: request/correlation ID, client and integration IDs, tool, outcome class, duration and byte count. Redact authorization headers, access/refresh tokens, OAuth codes, approval handles, arguments containing personal data, notes and provider responses. Keep business audit records separate from operational request logs.

## Authorization and owner identity

Use an Auray-controlled OAuth authorization server and MCP resource-server validation, hosted within the API unless an owner-approved identity provider is selected later. The owner remains the single resource owner. The owner signs in through the current Admin authentication flow (password plus TOTP), reviews client identity and requested scopes in an owner-controlled consent page, and explicitly grants only selected scopes. OAuth never turns an agent into an Admin BFF client.

| Authorization option | Benefit | Cost / risk | Recommendation |
|---|---|---|---|
| Reuse Admin cookie, BFF key or signed proxy identity | No OAuth implementation. | Violates the owner decision and MCP resource-server boundary; grants the broad owner session and is not a client-specific, revocable grant. | Reject. |
| New OAuth authorization server in the API | Uses the existing owner/MFA identity and same API origin; no new provider dependency; keeps grant checks close to service authorization. | Auray must implement and maintain OAuth metadata, client registration, consent, tokens, rotation, revocation and migrations to the protocol; requires a security-reviewed library and conformance testing. | Recommend for the current topology if implementation evidence supports the required clients. |
| External managed OAuth/identity provider | Mature OAuth features may reduce protocol implementation burden. | Adds a provider, owner identity linking, secrets/availability and consent integration; no such provider is currently approved/configured. | Keep as an owner decision if a concrete provider materially reduces risk. |

Do not hand-roll cryptographic token primitives. If no maintained OAuth implementation can satisfy MCP discovery, resource indicators, public clients/PKCE, CIMD/DCR policy and immediate grant revocation within the API architecture, pause and seek owner approval for an external authorization service rather than falling back to BFF credentials.

Implement OAuth 2.1 authorization code with PKCE (S256), `state`, exact redirect URI validation, issuer identification, resource indicators, short-lived access tokens and rotating refresh tokens. Enforce the token audience against the exact Auray MCP resource. Use opaque, high-entropy tokens stored only as hashes so integration revocation and the global switch take effect on the next request; do not put sensitive business claims in a bearer token. Refresh-token rotation detects reuse and revokes the token family. Do not place access tokens in URLs, logs or Admin page listings.

Support OAuth Client ID Metadata Documents (CIMD) and, only where required for compatibility, Dynamic Client Registration. Registration creates an untrusted client record, never an authorization grant. Require owner consent before issuing any token. Treat remote client metadata retrieval as SSRF-sensitive: HTTPS only, safe DNS/IP resolution, no loopback/private/link-local destinations, bounded response, redirect restrictions, strict metadata validation and no credential forwarding. An owner-approved pre-registration option is appropriate if a client’s registration flow cannot safely be supported. Exact redirect URI and client-binding requirements must be verified with the supported clients.

MCP protected-resource metadata and authorization-server metadata must follow the current MCP authorization specification. Publish `WWW-Authenticate` metadata and required-scope hints on unauthenticated calls. The owner approval page is an ordinary authenticated Admin route behind the Admin BFF and CSRF protections; browser sessions never leave the browser boundary. Do not reuse `__Host-auray-admin`, `ADMIN_BFF_KEYS`, or the signed proxy identity for agent credentials.

Fresh owner verification is required for initial grant, scope elevation, MCP re-enable and other sensitive security changes. Keep individual revoke and emergency global disable available to an authenticated owner through the protected Admin route; apply CSRF, audit, and the existing account-security step-up policy as appropriate without delaying the deny path.

Additional durable records are required before implementation: client registrations/metadata, grants and scopes, hashed access/refresh token families, authorization codes/PKCE challenge state, global access and write gates, pending action proposals/approvals, idempotency records and MCP audit attribution. Existing `admin_users`, MFA, `admin_sessions`, and `audit_events` are useful owner and audit foundations, not an OAuth grant store. Schema, token key management and retention need migration review in the implementation issues.

## Proposed grant scopes

Issue only scopes selected by the owner. Scope checks occur in the MCP handler and again at the application-service boundary; a valid token alone grants no broad owner role.

| Scope | Allows |
|---|---|
| `analytics:read` | Period summaries, trends, product rankings and current operations. |
| `catalogue:read` | Products, categories, variants and approved existing image metadata. |
| `catalogue:write` | Product drafts/content, category create/update and permitted variant details. |
| `inventory:read` | Variant stock/availability and inventory alerts. |
| `inventory:adjust` | Explicit variant on-hand adjustment; never direct reservation mutation. |
| `orders:read` | Bounded order search, details and recent orders with minimized fields. |
| `fulfilment:read` / `fulfilment:write` | Queue/details/history and allowed state transitions. |
| `delivery:read` / `delivery:write` | Existing delivery quote/payment observations and supported updates. |
| `customers:read` | Search, profile and order history only while the existing customer-read gate is enabled. |
| `customers:correct` | Supported order/customer association correction; sensitive and explicitly approved. |
| `refunds:read` / `refunds:initiate` | Review/refund status; eligible refund initiation subject to stronger verification. |
| `settings:read` / `settings:write` | Permitted business settings only; no credentials, auth, MFA or provider configuration. |

Refuse unknown scopes. Removing a scope revokes its access on the next call, invalidates pending approvals that depend on it, and is auditable. Reauthorization may add scopes only after new owner consent.

## Proposed Admin management page

- **Route / navigation:** `/mcp`, sidebar label **MCP** under the existing Admin shell. Owner-only, same BFF/session/CSRF boundary and design tokens.
- **Server access:** the actual deployed endpoint once hosting is configured; copyable endpoint and non-secret setup snippets; separate indicators for API health, MCP availability, owner-enabled access and external write gate. One global disable control. Display no URL until the deployed origin is configured.
- **Connect an agent:** generic Streamable HTTP and OAuth setup, scopes, browser consent, disconnect/reconnect steps and troubleshooting. Add current client-specific examples only when official docs and practical tests verify them. Never put bearer credentials in examples.
- **Authorized integrations:** client name/ID, consent state, scopes, authorization and last-seen times, scope edit and revoke actions. An authorization record is not a live session indicator; do not imply a connection is active from historical activity.
- **Action approvals:** pending sensitive proposal, initiating integration/client, exact normalized action and target, changed values, expected state, consequence, expiry and owner approve/reject. Approval confirmation requires fresh owner verification for high-impact and sensitive security changes. No model-supplied text can claim approval.
- **Activity:** bounded, redacted audit history with tool, client/integration, target identifier where safe, timestamp and success/denied/failed/uncertain outcome. Do not show tokens, raw prompt, full customer record or payment-provider payload.
- **Restriction and states:** explain image uploads remain manual owner work in Admin. Include loading, empty, error, disabled, expired/revoked and unauthorized states. Global disable must work even if the page fails to load (API-side setting/kill path).

Low-fidelity proposal (for owner review):

```text
Admin sidebar                      MCP
                                  Server access
                                  [API healthy] [MCP available]
                                  Owner access: [Disabled] [Enable]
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

Proposed gates: process/API enabled, owner global MCP access enabled, and external MCP writes enabled are distinct. Access and writes default off. Before COD-494 safeguards are implemented and approved, COD-493 writes may be tested in isolation but must not be advertised or executable remotely. Disable must deny new work immediately and invalidate pending approvals; rollback removes MCP routing or disables the MCP gate without disturbing storefront/Admin. No infrastructure or environment change is made in COD-490.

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
| COD-490 | This proposal: service placement, operation inventory, scopes, OAuth, confirmation, page, deployment and threat model. Owner approval precedes implementation. |
| COD-491 | API MCP module and authorization foundation, registration/consent, revocation, global disable, owner page shell and non-secret setup. External writes off. |
| COD-492 | Read-only tool adapters with bounded schemas and privacy projections; existing customer gate preserved. |
| COD-493 | Typed write adapters tested in isolation; no externally usable write execution. |
| COD-494 | Shared approvals, durable idempotency, concurrency/stale-state checks, attribution and uncertain-outcome recovery. Verify before enabling writes. |
| COD-495 | Test official clients and deployment path; update compatibility/onboarding from observed results; owner reviews and performs acceptance. |

**Sequencing issue:** COD-491 currently says it may offer a “test read”, but COD-492 owns read tools. Keep COD-491 discovery/health only (or a non-business diagnostic) and defer all business reads to COD-492. Do not expose COD-493 mutations before COD-494 approves the shared execution gate. COD-495 should document its test results, not act as a blanket release checklist in this design task.

## Open decisions before implementation

Owner approval is needed for this proposed NestJS placement, OAuth issuer ownership/client registration policy, final scope names, token lifetime and audit retention, whether to select a managed OAuth provider, the deployed MCP hostname, and high-impact fresh-verification policy. No live endpoint or public client compatibility claim is made here. See [tool inventory](mcp-tool-inventory.md) and [security design](mcp-security.md).

## Official protocol references

- [MCP 2026-07-28 Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [MCP security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
- [Official TypeScript SDK: HTTP serving](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/serving/http.md)
- [Official TypeScript SDK v2 migration and 2026-07-28 support](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
