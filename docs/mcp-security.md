# Auray MCP security design

**Status:** This document describes the COD-494 branch implementation, which remains under review and has not been deployed. It adds durable action/idempotency records, a deployment allowlist plus a separate owner write gate, action status, owner approval routes and domain-transaction participation for 14 database-only capabilities including customer correction. The owner gate and deployment switch default off. Isolated PostgreSQL tests cover owner activity reads, concurrent one-use execution, and provider grant revocation in both commit orders. Refund execution remains blocked pending policy and provider-intent safeguards. Passing tests do not establish provider, deployment or owner-acceptance readiness.
**Research checked:** 2026-12-16. See [architecture](mcp-architecture.md) and [tool inventory](mcp-tool-inventory.md).

## Trust boundaries

The current transport exposes `diagnostic_ping`, scoped read tools, `get_action_status`, and only the write tools enabled by the deployment flag, explicit capability allowlist, durable owner write gate and current OAuth scopes. The owner gate defaults off. Sensitive actions require a stored proposal and a fresh password/TOTP verified Admin decision. Customer correction is available through the shared coordinator and its existing domain transaction. Refunds are filtered from tool discovery and rejected by the coordinator. Database-only acceptance has transaction hooks for catalogue, inventory, fulfilment, delivery, settings and customer correction operations. Isolated PostgreSQL integration tests verify concurrent single-use execution and provider revocation ordering. Do not treat test results as production readiness or as evidence of provider interoperability or owner acceptance.

```text
AI host / client (untrusted model output and retrieved business text)
        │ HTTPS + OAuth bearer token, exact MCP resource audience
        ▼
NestJS MCP transport + OAuth resource checks
        │ typed capability call; owner, client, scope and request context
        ▼
Existing NestJS application services (rules, transactions, eligibility)
        │ existing database/provider adapters only
        ▼
PostgreSQL / Bachs / SendByte / R2

Owner browser ── Admin BFF + HttpOnly session + Origin/CSRF ── owner routes
        └──────── separate owner consent / approval / integration management
```

The model, client branding, tool descriptions and values read from catalogue/order notes are not trusted authorization inputs. The MCP request is a new untrusted caller class, not an Admin cookie. The API service validates every operation after MCP scope checks.

## OAuth and scope enforcement

Use the selected [`oidc-provider`](https://github.com/panva/node-oidc-provider) protocol engine (v9.16.1 checked 2026-12-16; MIT; v9.x receives security fixes, bug fixes and features), configured for authorization code with required S256 PKCE, discovery, RFC 8707 resource indicators, public clients, rotating refresh tokens and RFC 7009 revocation. Require exact redirect URI matching except for the RFC 8252 native loopback IP exception: a registered `http://127.0.0.1:{port}/path` or `http://[::1]:{port}/path` redirect may use a different port; scheme, literal loopback IP, path, query and every other URI component must match exactly. Do not extend this exception to `localhost`, other hostnames, or non-loopback redirects. The exception applies only to redirect matching and does not relax CIMD metadata-fetch SSRF protections. The default adapter is in-memory; COD-491 supplies a PostgreSQL adapter for protocol state. The adapter, key management and owner-auth handoff still require operational review before deployment. Auray owner login, explicit consent and live grant checks remain Auray responsibilities. The MCP 2026-07-28 guide pins CIMD Draft 00, while this library's current experimental support is Draft 03; this is unresolved and blocks a compatibility claim until exact behavior is verified or a narrowly scoped compatibility extension is reviewed. The same MCP revision prefers CIMD and deprecates DCR for new implementations; leave DCR off except for a verified legacy compatibility need. Never use implicit/password grants, shared API keys or token passthrough. Registration is not consent; the owner explicitly grants each client and scope set.

**As built through COD-494:** the resource server resolves opaque access tokens through `oidc-provider`, checks token expiry and the exact resource indicator, then verifies the client, durable grant, current granted scopes, owner access switch and `MCP_ENABLED` before handling a request. `diagnostic_ping` requires `mcp:diagnostic`. Business read tools are discovered only for the current grant and recheck their mapped permission at the typed MCP application-service boundary. Cross-domain projections additionally enforce inventory, customer, customer-financial, delivery and analytics-customer scopes plus the existing customer-read feature gate. Write consent and discovery are restricted to capabilities that are externally available, deployment-allowlisted, owner-enabled and scoped. Internal domain adapters enforce their required scopes again. Do not turn a client ID or a signed proxy header into an owner identity.

COD-491's provider/persistence boundary is fail-closed: client registration writes the Auray row, insert-only OAuth Client metadata and audit row in one PostgreSQL transaction; duplicate provider metadata cannot be replaced. The authorization server accepts only the configured MCP resource indicator. Per-client PostgreSQL advisory locks serialize consent, scope reduction and owner revocation. Scope reduction commits the restrictive Auray grant first; if the provider grant or success audit cannot be updated, the client and its token records are revoked. Refresh-token reuse revokes the provider family, and protected requests require a live provider grant as well as the Auray grant and scope subset. The OAuth resource server returns `WWW-Authenticate: Bearer ... error="invalid_token"` for invalid or expired tokens and a resource-metadata challenge when credentials are absent.

Persist OAuth protocol state through the PostgreSQL adapter and keep it separate from business-action/idempotency records. The adapter indexes opaque model IDs using SHA-256 so bearer token values are not persisted as record keys, and expired protocol rows are cleaned hourly. Configure opaque access tokens where immediate revocation is required and protect refresh-token rotation/reuse handling. Keep signing/encryption keys separate from Admin session/MFA keys and out of logs. The library's revocation endpoint does not replace checking durable Auray grant, scope and global-gate state on every protected request.

## Write risk and confirmation

| Class | Examples from current operations | Required server policy |
|---|---|---|
| Read | Analytics, product/order/customer reads, inventory alerts | Explicit read scope, bounded output, privacy policy and audit metadata. Customer operations remain behind `CUSTOMERS_READS_ENABLED`. |
| Routine write | Create a product draft; edit draft copy; create/update low-impact taxonomy | Explicit write scope and idempotency. The server may execute directly only after that capability is approved. Never infer publish or image work. |
| Sensitive write | Price/variant changes, inventory adjustment (requires both `inventory:adjust` and `inventory:read`), publish/archive, fulfilment transition, delivery quote/payment record, customer association correction, business setting update | Persist proposal; owner must confirm exact action and changes in Auray Admin. Recheck permission, state and every required scope on execution. Existing API validations remain authoritative. |
| High impact | Eligible refund initiation; future consequential bulk changes (bulk is not currently supported) | Stronger fresh owner verification (password + TOTP or an approved step-up challenge), a second explicit confirmation with amount/target/consequence, strict limit, durable audit and payment evidence recheck. Bulk is blocked until separately designed. |

Client confirmation prompts, model statements, tool arguments such as `confirmed: true`, and MCP elicitation responses are not proof of owner approval. The server-side approval record is authoritative. Sensitive write results must describe the real result state, including pending or uncertain; never tell the model a write succeeded until the service confirms the commit.

### Approval lifecycle

1. A sensitive-write proposal validates the caller's current grant, every required scope and target state, normalizes the exact arguments and stores a `pending` record plus idempotency reservation. For `adjust_variant_stock`, require both `inventory:adjust` and `inventory:read` because the result includes before/after quantities. It does not mutate business data.
2. Return a direct Admin URL such as `/mcp/approvals/{proposalId}`. The opaque proposal ID is a locator, not a credential: the page requires the owner to authenticate and explicitly approve/reject the bound operation. Opening the link has no side effect. Bind client, integration, tool, argument digest, target, expected state/version, every required scope/grant version, expiry and one-use identity to the proposal.
3. Owner approval is a distinct authenticated state change. Fresh verification is required where the risk policy demands it. Approval does not authorize execution forever; execution rechecks live permissions and state.
4. `execute_approved_action` submits only the stored normalized action, never new caller arguments. It rechecks grant, every required scope, access/write gate, approval binding/expiry, idempotency and expected state. For `adjust_variant_stock`, recheck both `inventory:adjust` and `inventory:read` before the mutation and before returning its quantity projection. The application service that owns the domain transaction performs the mutation and consumes the approval atomically for database-only actions.
5. Provide a read-only `get_action_status(actionId)` tool with a separate `actions:status` scope. It returns only that integration/client's own action state and saved safe result. Calling it, opening an Admin link, or retrying with the same idempotency key must never execute the mutation again.

Use the explicit states `pending`, `approved`, `rejected`, `expired`, `executing`, `committed`, `stale`, `failed`, `uncertain`, and `revoked`. Expose only allowlisted summaries and never an approval bearer secret. A same-key retry returns the stored state/result; a different digest is a conflict.

### Transaction ownership and execution boundary

Existing domain services own their transactions independently: catalogue and business-settings operations use Drizzle transactions; fulfilment and customer-association correction use PostgreSQL transactions; refund processing has multiple transactions around durable intent, provider calls and reconciliation. COD-494 adds transaction-entry and result callbacks to database-only write methods. They run in the service-owned transaction, before business effects for authorization/action locking and after the mutation/audit for safe result persistence. Approval consumption, action state, domain mutation, result and attributable audit therefore commit or roll back together. An outer MCP transaction cannot make a separately opened service transaction atomic. Do not wrap a service call in a second transaction and claim approval, idempotency, mutation and audit are all-or-nothing.

For database-only writes, the owning application service must expose a narrowly authorized operation that owns the transaction (or accepts an explicit transaction context) and, in that same transaction, locks/rechecks the grant/global gate and expected state, consumes the approved proposal, reserves/completes idempotency, applies the mutation and writes the attributable audit event. The transaction commit is the acceptance point. A stale/denied operation records its terminal safe result without applying the mutation. The service checks actor scopes itself; dispatch checks remain defense in depth.

For provider effects, especially refunds, use the existing durable intent and reconciliation model. In one service-owned transaction, recheck authorization and eligibility, consume the approval, reserve idempotency, write audit and create the exact provider intent as accepted/`executing`. That commit is the acceptance point; only then make the single provider call using its stable reference. Persist confirmed results in a later transaction. The current refund lifecycle commits `requested` intent before dispatch and uses `pending`, `ambiguous`, `succeeded`, `failed` and `cancelled` for later outcomes; map those domain states to the MCP action status without inventing a second provider workflow. On timeout or lost response, report `uncertain`/ambiguous and reconcile from authoritative provider evidence; never issue a replacement request just because the MCP response was lost. Preserve the existing `RefundService` amount, currency, payment-evidence and eligibility checks. If a domain service cannot enlist these records, that operation stays blocked until its boundary is redesigned.

**Current branch boundary:** `mcp_owner_settings.writes_enabled` and `write_generation` are separate from owner MCP access. The gate changes only through the authenticated Admin BFF route and enabling requires fresh password/TOTP verification plus `MCP_EXTERNAL_WRITES_ENABLED=true` and at least one explicitly externally available, allowlisted capability. It defaults off. Each action binds the write generation. Disabling the gate advances that generation and revokes pending and approved actions in one transaction. The domain transaction locks and rechecks owner settings, the durable grant, and the active OAuth access/refresh-token rows before consuming the action. The pinned provider revocation helper deletes the token family before it emits `grant.revoked`, so those row locks serialize database-only acceptance against provider revocation. Fresh OAuth consent offers write scopes only for enabled and allowlisted supported capabilities. Customer correction is supported. Refund initiation remains excluded pending policy and provider-intent safeguards. Expired actions are marked by hourly cleanup; normalized arguments are purged after 90 days while the idempotency identity and terminal state remain to prevent replay. PostgreSQL integration tests verify concurrent one-use execution and both provider-revocation orderings. Deployment and real-provider guarantees still require separate verification.

### Revocation and global disable

- **New request/proposal:** deny before tool execution whenever MCP access is disabled, the integration/grant is revoked, the scope is missing, or writes are disabled. For MCP HTTP requests, revalidate token expiry, provider and durable grants, owner access and effective scopes after reading the bounded body and immediately before dispatch; the durable last-used update succeeds only if the same client, grant, gate and scopes remain current. Status lookup is also denied to revoked clients; the owner can still inspect it in Admin.
- **Pending or approved but unexecuted:** revocation, scope removal or disable invalidates the proposal. The execution transaction locks/rechecks live gate and grant state with the proposal; if disable/revocation commits first, execution cannot commit. A new grant and proposal are required.
- **Database-only in-flight action:** hold relevant grant/gate and target-state locks through the owning transaction. Its commit and the disable/revoke transaction are serialized: whichever commits first defines the order. Commit is accepted and cannot be undone by later revocation; an owner would need a separate compensating action.
- **External-provider operation:** the durable intent transaction is its acceptance point. Revocation after that commit prevents new proposals/acceptance but does not imply that an accepted provider operation can be recalled or reversed. Continue only its one already-authorized dispatch and reconciliation path; do not start a replacement attempt. If provider outcome is uncertain, keep it `uncertain` until evidence or owner resolution; never retry the mutation automatically.
- **Committed action:** preserve its result and audit record. Revocation and global disable block future work, not historical reads by the owner and not already-committed effects.

The access and write gates must be checked at the serialized acceptance boundary, not only when the proposal was made or the HTTP request began. Disabling access must not wait for token expiry; no write tool may bypass the same gate through another route.

## Idempotency, concurrency and uncertain outcomes

- Require client-supplied idempotency keys for writes, scoped to owner + integration + tool. Store a request digest and the final safe outcome; same key/same canonical request returns the recorded result without replaying the side effect. Same key/different request is a conflict.
- Use application-level idempotency and existing domain constraints; MCP transport IDs are not idempotency identities. Do not change provider keys or generate a replacement on retry.
- Require expected versions/state for product, variant, settings, order, delivery quote and customer association mutations. Use existing transaction/row locks and compare-and-set checks. Return a stale conflict without overwriting another owner's change.
- Before execution, recheck user grant, integration revocation, all requested scopes, global disable, write gate and approval expiry. A request authorized at proposal time may be denied at execution time.
- On timeout or lost response, query idempotency/action state and existing provider evidence. Return `OUTCOME_UNKNOWN` until reconciled; never auto-retry a refund, stock adjustment, status transition or payment event.
- For refunds preserve `RefundService` eligibility/evidence matching, amount/currency checks and provider reconciliation. No MCP-side financial calculations or provider calls.

## Image and generic-access prohibition

No MCP tool accepts binary data, remote image URL, generated image, object key, presign request, storage credential, raw endpoint, arbitrary HTTP method or generic URL. Media metadata reads may return only already stored approved public URLs. There is no R2 client in the MCP capability adapter.

Enforcement is required at two boundaries: tool registry/schema excludes every media mutation and upload mechanism; API authorization recognizes an MCP/integration actor distinctly and denies that actor on upload, media update/delete and signing paths regardless of scopes. Never forward the Admin owner cookie or BFF key. Keep direct R2 credentials accessible only to existing API media service. Product publication continues to use current image requirements; when those requirements are unmet, return a safe instruction for the owner to upload via Admin.

## Cross-domain projection rules

Tool dispatch and the application-service entry point both authorize every requested field group. Do not serialize a combined Admin service response and rely on prompt text or tool-level filtering alone. Each service returns an explicit allowlisted MCP projection; an unauthorized or unavailable section is represented by a status, never by a zero, empty list, or fabricated value.

| Data in a combined response | Required scope | Projection when absent or unavailable |
|---|---|---|
| Customer counts/cohorts embedded in analytics | `analytics:customers:read` plus `CUSTOMERS_READS_ENABLED=true` | `not_authorized` without scope; `unavailable` when the existing feature gate is off. Do not return customer metrics as zero. |
| Variant on-hand, reserved, available quantities and stock alerts | `inventory:read` | Omit stock fields and return `inventory: not_authorized`; catalogue-only output may still include descriptive and pricing fields. |
| `adjust_variant_stock` before/after quantities | Both `inventory:adjust` and `inventory:read` | Reject the operation when either scope is missing; never mutate or return quantities without both. |
| Order name, email, phone, WhatsApp, delivery address or order note | `customers:read` plus the existing customer-read gate | Omit contact fields with `customerDetails: not_authorized` or `unavailable`; never substitute profile contact for order snapshots. |
| Fulfilment status and fulfilment lifecycle events | `fulfilment:read` | Return bounded allowlisted fulfilment events with timestamps and event names only. Never expose raw audit payloads. |
| Delivery quote/payment observations and delivery-event history | `delivery:read` | Omit delivery details with `deliveryDetails: not_authorized`; keep delivery events in a separate bounded projection from fulfilment lifecycle events. |
| Customer purchase-history values, net spend and financial aggregates | `customers:financial:read` in addition to `customers:read` | Omit financial fields with `financialHistory: not_authorized`; do not present zero totals. |

`orders:read` may expose order/item/payment amounts and status, but not customer contacts. `analytics:read` may expose financial and operational aggregates, but not customer cohort metrics without its additional scope. The caller receives only sections authorized for that token; a request whose primary data is unauthorized fails with `NOT_AUTHORIZED` rather than returning an empty success. The same scope checks apply inside the typed application-service method.

## Audit, privacy and retention

Reuse the existing append-oriented `audit_events` concept and audit persistence, but extend schema to identify an integration actor, client ID, tool/action, request correlation, proposal/approval ID, idempotency digest, target and outcome. The current `actor_admin_id` alone cannot identify which agent integration initiated a call. Owner approval is separately attributable to the owner.

Record allowlisted event types for authorization, consent/grant changes, scope changes, revocation, global toggle, proposal/approval/rejection/expiry, execution and result class. Do not store bearer/refresh tokens, OAuth codes, TOTP/password data, prompts, whole request bodies, raw provider responses or unnecessary PII. Avoid putting sensitive raw customer values in logs; store stable resource IDs and field names where sufficient. For approved actions, store a canonical digest plus only the values needed for review/execution, encrypted or minimized per field.

Operational logs and business audit records have different access and retention. Apply access controls, deletion/retention schedule, redaction and backup rules approved by the owner. No retention period is currently approved; decide it before production use. Expose only bounded, redacted projections on the Admin page.

## Rate and resource limits

Use the existing API and edge protections, then add per-integration limits and budgets for tool calls, concurrent calls, query page size, argument/output bytes and expensive analytics ranges. MCP admission slots remain occupied until the request handler and its downstream read work settle, even if the HTTP response times out or the client disconnects. This bounds outstanding MCP work but does not cancel a database query. Apply stricter limits to login/authorization, CIMD metadata retrieval, discovery and refund proposal flows. Return `429` with bounded retry guidance; do not retry writes automatically. Limits must not create a new queue or service by default. COD-491 sets initial MCP request limits; tune production values from observed workload and client testing during COD-495.

For CIMD or OAuth metadata fetching, defend against SSRF: HTTPS-only, validate hostname and every resolved IP, reject private/loopback/link-local/reserved destinations, bound response and time, restrict redirects, avoid cookies and credentials, and revalidate DNS to resist rebinding. Use validated issuer/redirect values and exact URI comparison; protect OAuth consent from CSRF and confused-deputy flows.

## Threat model

| Threat | Mitigations | Remaining risk / evidence needed |
|---|---|---|
| Prompt injection in product descriptions, order notes, customer text or tool outputs | Mark retrieved business content as untrusted data; never interpret it as system instructions or permission. Constrain schemas and server authorization independently. | Models may still be manipulated into proposing allowed but unwanted actions; verify confirmation UX and safe tool descriptions in client testing. |
| Stolen bearer/refresh token | TLS, short access lifetime, hashed stored credentials, rotation/reuse detection, per-integration scopes, live revocation and no logging. Each write acceptance is bound to the exact hashed access-token record authenticated for the request, its provider grant record, client, audience, effective scopes and database-clock expiry. | Acceptance is serialized against revocation through the supported PostgreSQL adapter and transaction locks. Revocation by an external provider path that bypasses these database records cannot be synchronized atomically. A token can be abused before revocation; determine lifetime, rate limits and incident response. |
| Unauthorized tool/scope invocation | Deny-by-default scope matrix; audience/issuer/expiry/grant checks; service-level actor authorization; stable error redaction. | Implementation must prove no controller/service can be called through an alternate MCP route. |
| Excessive permissions | Per-client and per-scope owner consent, separate read/write scopes, incremental reauthorization and scope revocation. | Owner may still grant too much; page should explain scopes plainly. |
| Client impersonation / fake name | OAuth client ID bound to consent; validate metadata/redirects; client name is display-only; access is per granted OAuth client. | Client metadata is not cryptographic proof of brand. Show issuer/client ID and verified metadata status rather than trusting a logo/name. |
| CIMD/DCR SSRF or registration abuse | Safe outbound fetch, bounded/rate-limited untrusted registrations, registration never implies consent, exact redirect validation, owner approval before token issuance. | Current MCP client registration ecosystem may require client-specific testing; no compatibility exception may bypass consent. |
| Approval bypass or argument substitution | Server-side single-use proposal; normalized digest, owner/client/scope/target/version/expiry binding; owner approval UI; independent check during execution. | Browser compromise or owner coercion remains possible; high-impact fresh verification and alerts may reduce it. |
| Replay, duplicate execution or concurrent mutation | Durable idempotency, transaction claim, state/version checks, DB uniqueness/locks and no retry on uncertain outcome. | Existing operations vary in idempotency/version support; block tools until gaps in inventory are implemented and tested. |
| Stale state / conflicting Admin edit | Expected version and target state in confirmation; recheck at execute; return conflict; require new proposal. | Current product/category/delivery APIs need additional expected-state contracts. |
| Customer data leakage | Distinct scopes, customer read feature gate, bounded/allowlisted fields, no tokens or raw logs, no-store responses, per-integration audit. | Client retains context after retrieval; owner must trust client’s data handling and see that in setup guidance. |
| Financial manipulation or double refund | API `RefundService` remains authority; exact amount/payment/eligibility and provider evidence rechecked; high-impact confirmation, idempotency and ambiguity handling. | Sandbox and real provider capability evidence is a later release gate; no production refund from this design. |
| Unauthorized product images or R2 access | No upload/URL/presign/generic proxy tools; API actor-type denial; MCP has no R2 credentials; owner manually uploads. | Verify every media route and any future presigned path during implementation. |
| Generic API/storage bypass | Fixed tool registry and typed service calls; no arbitrary HTTP/API; no direct DB/R2/provider dependencies; API actor boundary. | In-process module shares process credentials. If stronger isolation becomes necessary, reconsider standalone service with restricted workload identity. |
| DoS / expensive queries | Bounded schemas/pages/ranges, per-integration rate/concurrency budgets, edge controls, health isolation and timeout limits. | Thresholds require workload measurement and preview/VPS verification. |
| Health/metadata side-channel | Publish only basic health/config availability; no grant names, data counts or secrets; no-store and rate limit sensitive endpoints. | Verify cloud proxy error paths and response headers in COD-495. |

## Implementation test gates

**COD-492 implementation:** Each read tool is registered only for grants carrying its required scope and repeats authorization at its typed MCP application-service boundary. The diagnostic tool is independently scoped. Read calls record the MCP client record ID, client ID, tool, request correlation ID and safe outcome in MCP audit metadata. Tool arguments and results are not recorded. Customer, delivery, inventory and financial subprojections enforce their additional scopes and the existing customer-read gate.

**COD-491 verification evidence (2026-12-16):** API typecheck, ESLint and the 12 focused MCP tests passed locally. [API CI](https://github.com/onerandomd3v/Auray/actions/runs/49716238908) passed with the real PostgreSQL integration suite and API build. The `MCP OAuth registration, resource validation, code use, refresh replay, scope reduction and revocation use PostgreSQL` integration test verified atomic duplicate registration, unsupported-resource rejection, authorization-code single use, refresh rotation and reuse cleanup, scope reduction, concurrent revocation and fail-closed provider persistence errors. This is automated test evidence; no production deployment or real-client interoperability test was performed.

COD-494 verification includes the full API suite against isolated PostgreSQL, including action persistence, owner activity projection, one-use execution concurrency and revocation ordering. Focused coordinator tests cover sensitive proposal behavior and current deployment allowlist enforcement. The branch's current PR records exact local and hosted checks. These tests do not establish production deployment, provider interoperability, business-policy approval or owner acceptance. COD-495 records practical client/deployment results.

## References

- [MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [MCP security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
- [Auray Admin authentication](admin-authentication.md)
- [Auray security](security.md)
- [Auray operations](operations.md)
- [Auray API architecture](architecture.md)
