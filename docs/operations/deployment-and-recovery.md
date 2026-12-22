# Deployment and recovery standard

Use the [environment configuration guide](../env-guide.md) for the current environment-variable reference and Compose pass-through audit. This document remains the source for deployment, backup and recovery procedures.

For owner-reviewed transition of products already assigned directly to primary categories, follow [Category hierarchy rollout](category-hierarchy-rollout.md). Deployment does not automatically reassign category data.

## Target topology

One client-provided VPS with Docker Compose and Caddy serving independently deployable storefront, admin and API; PostgreSQL privately networked. Cloudflare proxies DNS and fronts the three application origins; R2 serves authorized product media. Never expose PostgreSQL or app internal ports publicly.

### Checkout shopper-IP signing key

Production Compose requires the shared `CHECKOUT_CLIENT_IP_HMAC_KEYS` and `CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID` settings in both Storefront and API. Generate a separate random 32-byte base64url keyring and keep it in the deployment secret store. Do not reuse customer BFF, OTP, rate-limit, cursor, admin or session keys. The API accepts the active and one previous key. Storefront signs each checkout with the active key, a canonical client IP, issue time, checkout method/path, idempotency key and hashes of any customer credentials. Proofs expire after 60 seconds, with at most five seconds of future clock skew. Invalid or incomplete proofs are rate-limited against the socket peer and rejected. Requests without a proof remain guest-compatible and use the socket peer bucket.

For rotation, first deploy the API with both old and new keys while the old key remains active. After every API instance accepts both IDs, deploy the Storefront keyring with the new active ID. Confirm all Storefront and API instances use the new signer/verifier configuration, wait for the 60-second proof window to drain, then remove the previous key from both services. Keep the two keyrings and active ID synchronized. A mixed or missing key configuration prevents shopper-specific rate-limit isolation, so verify startup configuration before routing checkout traffic.

Checkout address reference-data provenance and update checks are described in [Geographic reference data](../development/geographic-data.md).

## Environments

Local dev, CI, and production. No permanent staging infrastructure required; use isolated integration tests and Bachs/SendByte sandbox. No production credentials in PRs or CI logs.

## Temporary cloud staging

This topology is temporary staging guidance only. It does not replace the production deployment standard above or establish provider-account, sandbox, security, or production readiness.

### Deployment-only configuration

- Create separate Vercel projects for `apps/web/storefront` and `apps/web/admin`, each with that application directory as its Root Directory. Keep the pnpm workspace root and lockfile available to the build, enable inclusion of source files outside the Root Directory for the shared `@auray/brand` package and Next.js output tracing, use Node.js 24, and let each project run its package `build` script. Set `NEXT_PUBLIC_SITE_URL` at build time. Set each exact public HTTPS origin in the app/API settings: `ADMIN_PUBLIC_ORIGIN` must match `ADMIN_AUTH_ORIGIN`; `AURAY_STOREFRONT_ORIGIN` must match the deployed storefront origin.
- On Vercel Admin, store all Admin BFF and client-identity keys as server-only environment variables. Set `ADMIN_API_ORIGIN` to the exact public HTTPS Railway API origin and set `ADMIN_API_HTTPS_TRANSPORT_VERIFIED=true` only after reviewing that route and verifying the API BFF key/key ID pairing. Do not set `ADMIN_API_PRIVATE_NETWORK_VERIFIED=true` for a public cross-provider path. Set `ADMIN_TRUSTED_CLIENT_ADDRESS_SOURCE=vercel` only when traffic enters Vercel directly; do not put another proxy in front of this ingress mode. The API still requires its BFF transport key, owner session, exact origin and CSRF checks.
- Deploy Railway's API service from the repository root build context using `apps/api/Dockerfile`; the Dockerfile copies workspace files from that root. Let Railway provide `PORT`, use the image's `node dist/main.js` command and `/ready` health check, and configure API secrets/origins in Railway variables. Do not set a migration command on the API service or run migrations automatically at startup.
- Use Neon's pooled connection string as runtime `DATABASE_URL`. For the reviewed, separately invoked migration job, supply the direct endpoint as `DATABASE_MIGRATION_URL`; leave migrations an explicit operator action and do not use the pooled endpoint for schema migration operations.
- Add one dedicated, always-on Railway worker service from the same API image. Set its start command to `node dist/admin-scripts/scripts/workers/run-minute-jobs.js`, with the same runtime `DATABASE_URL` and Bachs/SendByte credentials as the API. Also set `ADMIN_AUTH_ORIGIN`, `ADMIN_AUTH_ENCRYPTION_KEYS`, and `ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID` on this worker so it can resolve reset and email-verification challenges before sending. Keep the worker keyring and active key ID synchronized with the API; follow the controlled rotation procedure in [Admin authentication](../security/admin-authentication.md), including retaining the previous key until rotation completes. Apply these same three Admin auth settings to any separately run staging outbox dispatcher. After applying the reviewed customer-auth migrations, stage its separate OTP, delivery-encryption, Storefront-BFF, rate-limit and client-IP signing keys in the existing server-side secret store. Configure the API with `CUSTOMER_AUTH_ENABLED=false`, its OTP HMAC and delivery-encryption keyrings, BFF keyring, rate-limit keyring and active IDs, client-IP signing key, exact origins, SendByte settings and delivery ceilings. Configure the Storefront with its BFF key, client-IP signing key, key ID, exact origins and verified HTTPS API transport. Configure the minute-jobs worker and every separately run outbox dispatcher with `CUSTOMER_AUTH_ENABLED=false`, `CUSTOMER_DELIVERY_ENCRYPTION_KEYS`, `CUSTOMER_DELIVERY_ENCRYPTION_ACTIVE_KEY_ID`, `CUSTOMER_RATE_LIMIT_HMAC_KEYS`, `CUSTOMER_RATE_LIMIT_HMAC_ACTIVE_KEY_ID`, and `CUSTOMER_OTP_SEND_LIMIT_15M` plus `CUSTOMER_OTP_SEND_LIMIT_1D`. Keep all API replicas and dispatchers synchronized during rotation. Before enabling customer authentication on any API replica, upgrade and drain every outbox consumer so no older dispatcher can claim an OTP row without customer-code handling. Confirm the SendByte account quota before activation and set the effective ceilings no higher than that quota or the documented hard limits. Enable the customer-auth gate on API and dispatchers only after migrations, consumer compatibility, secret parity and quota alignment are verified. Use one worker replica per environment, no public domain or port, and configure Railway to restart the service if the process exits unexpectedly. Set the worker's `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` to allow its current bounded batch to finish (start with 600 seconds, then validate the needed window from staging job durations). On `SIGTERM`, the worker stops scheduling new cycles and waits for all active child scripts to exit. At the drain deadline Railway may force-stop the container; processing leases then expire and retries remain protected by existing idempotency and database fencing. The worker sleeps between cycles, runs at most three child scripts at once, and skips elapsed slots rather than overlapping cycles. Child output is limited to aggregate counts; failed jobs use generic status messages and are retried on the next cycle. Railway Cron Jobs have a minimum five-minute interval, so they cannot meet this cadence; do not use them for these jobs. Do not add Redis, another queue, or a cron-triggered recovery flag such as `--retry-failed` to the recurring command. The existing VPS host cron/systemd behavior below remains unchanged.

Customer order access has an independent `CUSTOMER_ORDER_ACCESS_ENABLED=false` gate in both API and Storefront. Keep both gates disabled while API and Storefront versions are incompatible, including during rollback. Deploy and verify compatible builds of both applications before enabling customer order access in either one. For rollback, disable both gates first, then roll back both applications to a mutually compatible pair while retaining the forward database schema and financial records. Keep the gates disabled until `CUSTOMER_AUTH_ENABLED` is active, the customer-order migrations are applied, and the order-access and provider evidence gates in the [customer order portal contract](../features/customer-order-portal.md) are satisfied. When enabling it, provision a dedicated random 32-byte `CUSTOMER_ORDER_CURSOR_HMAC_KEY` distinct from every other customer key. The API fixes new eligible NGN card refund intents to organization-borne fees and requires authoritative zero-additional-fee evidence from the final provider result for success. Verify merchant permissions, refund eligibility and webhook reachability against the configured Bachs account before enabling customer-facing refund projections. The removed `BACHS_REFUND_FEE_BEARER` setting is no longer part of deployment configuration. Historical refund intents continue under their persisted dispatch terms.

#### Admin authentication encryption-key rotation

For a rolling rotation, first deploy a keyring containing both the previous and new encryption keys to every API instance and to the SendByte worker or separate dispatcher. Keep the previous key active during this compatibility phase so existing instances can still issue deliverable challenges. Then switch the active key ID to the new key on every challenge-issuing API instance and on the dispatcher; verify the rollout is complete across all replicas before continuing. The dispatcher must retain both keys so it can decrypt challenges issued during the rollout and challenges created under the new active key.

After all API issuers use the new active key, run `pnpm --filter @auray/api admin:rotate-auth-encryption` once from a controlled environment configured with the dual-key keyring and new active ID. The command re-encrypts persistent authenticator material and revokes outstanding short-lived challenges. Confirm it succeeds before removing the previous key from any API or dispatcher configuration. Challenges issued after the API cutover use the new key and remain deliverable because the dispatcher already has that key; challenges outstanding at the revocation pass must be requested again. Never retire the previous key before all issuers have switched and the revocation pass has completed.

#### Customer rate-limit HMAC-key rotation

For a rolling rotation, first deploy a keyring containing both the current and next rate-limit HMAC keys to every API instance and verify the rollout. Keep the current key active during this staging step. Then switch the active key to the next key across the fleet while retaining both keys, so every new request continues dual-writing and enforcing the greatest counter total across key versions. Drain and verify that no old-only API process remains. Keep both keys configured for at least 24 hours and one additional minute after the last old-only writer stops, then remove the previous key. Do not switch directly from old-only to new-only configuration because counters written under the old key would become invisible and rate limits could reset.

#### Vercel client-IP trust validation

The `vercel` client-address mode assumes requests reach Vercel directly. `VERCEL=1` identifies the runtime but does not prove the network path. Vercel documents that it overwrites `x-forwarded-for` at its ingress; when another reverse proxy sits in front, Vercel may see and report that proxy's address instead of the visitor's. Keep this mode disabled until the actual staging ingress has been checked. Use Vercel's managed domain or a custom domain configured for DNS-only resolution directly to Vercel; do not put a reverse proxy such as Cloudflare's orange-cloud proxy in front of this ingress mode. If a reverse proxy is required, use the existing signed-proxy path or correct the ingress design before enabling Vercel IP trust.

Before enabling the mode on the deployed Admin domain, record the ingress path and verify it with synthetic staging traffic: compare requests from two controlled egress IPs, send a forged `x-vercel-forwarded-for` value and confirm it does not change the address used by the Admin BFF, then check that the rate limiter distinguishes the two real egress addresses. Use a synthetic account and keep the requests below the lockout threshold. Do not add diagnostic endpoints or log raw IPs, tokens, cookies or credentials; record only pass/fail and the observed rate-limit behavior. Configure an alert for repeated scheduled-worker job failures from its sanitized status logs. If the IP check fails or the proxy path is uncertain, leave `ADMIN_TRUSTED_CLIENT_ADDRESS_SOURCE=vercel` unset and retain the signed Caddy proxy mode. Repeat the check after changing DNS, proxying or Vercel ingress settings.

### Application compatibility changes

The Admin BFF supports an explicitly verified HTTPS transport for cross-provider staging while retaining its BFF key, owner-session, origin, CSRF and per-route authorization checks. Its opt-in Vercel ingress adapter signs only Vercel's platform client-IP header and fails closed outside the Vercel runtime; the existing signed Caddy proxy path remains the default until the deployment ingress is validated. A dedicated API-image worker runs the one-minute outbox, customer-auth metadata cleanup and reconciliation scripts on Railway, without adding queue infrastructure or changing the VPS schedule. Customer-auth tables are additive and remain inactive until the explicit feature gates are enabled. The API migration config accepts an optional direct `DATABASE_MIGRATION_URL` and falls back to `DATABASE_URL` for existing environments. These additions do not alter commerce or payment state transitions.

Required production configuration for the storefront: `NEXT_PUBLIC_SITE_URL` set to the public storefront origin. It is inlined at build time, so set it in the image build environment; without it, social preview URLs point at localhost.

## Releases

Build immutable tagged images, require green PR checks, review Drizzle migration SQL, and take a verified backup before production migrations. Before any migration write, verify that the API runtime `DATABASE_URL` and migration job `DATABASE_MIGRATION_URL` reach the same intended database. Credentials and roles may differ, but confirm the database name and provider instance/project/branch rather than relying on Compose interpolation or database health. If target identity cannot be established, stop before running the migration. Then deploy only affected services and smoke-test storefront, Admin authentication, API health, and Bachs and SendByte integration configuration. Never automatically deploy from unreviewed PR code.

## Backups

Daily encrypted PostgreSQL backups to storage separate from VPS; initial retention: seven daily and four weekly copies. Use the reviewed scripts and isolated restore procedure in [`infra/backup/README.md`](../../infra/backup/README.md). Verify restore before launch and periodically; document RPO/RTO after infrastructure inspection. Back up media as required separately (R2 is storage, not by itself a backup strategy). Monitor backup failures, disk capacity, HTTP availability and reconciliation backlog.

## Incidents

- Webhook delivery failed during outage: reconcile pending Bachs attempts, idempotently apply verified receipts, never charge twice.
- Reservation timed out: check provider payment/checkout state before stock release; late money and unavailable stock go to review.
- Deployment rollback: roll back to previously working container image; DB schema migrations may need forward-fix or tested restore, not blind rollback.
- Admin account compromise: revoke sessions, rotate credentials/secrets, audit changes and investigate.

## Bachs reconciliation and ambiguous initiation recovery

Run the built operation script once per minute from the API container, for example `docker compose exec -T api node dist/admin-scripts/scripts/jobs/reconcile-bachs-payments.js --limit=50`. Keep one scheduler per environment; database leases and row locks also fence overlapping invocations and allow leases to recover after a worker crash. The command reports scanned, succeeded, held and closed counts, plus `ambiguousInitiations`. Alert when an initiation has no provider session for 10 minutes or longer, whenever reconciliation reports a held captured payment, and when normal pending/underpaid attempts repeatedly fail inquiry. Do not include API keys, webhook secrets, checkout URLs, guest tokens, customer data or raw provider payloads in alert output.

An ambiguous attempt has a persisted stable idempotency key, immutable request hash, account scope and dispatch timestamp. It retains its stock reservation while the provider outcome is unknown. For each reported order reference, inspect Bachs request logs using the stored request identity (never copy the key into general logs):

1. If Bachs created a session, verify its exact reference, NGN amount, account and checkout ID, then bind it with the session ID and the request-log/support evidence identifier:

   ```sh
   docker compose exec -T api node dist/admin-scripts/scripts/jobs/reconcile-bachs-payments.js --adopt-reference=AUR-ORDER --session-id=chk_... --evidence-ref=log_... --confirm-adopt
   ```

2. If the logs authoritatively confirm that the original request had no effect, retry the same persisted request and idempotency identity within 23 hours of dispatch. The command will refuse older requests, account-scope changes, existing sessions, active leases or unresolved signed webhook hints:

   ```sh
   docker compose exec -T api node dist/admin-scripts/scripts/jobs/reconcile-bachs-payments.js --retry-reference=AUR-ORDER --evidence-ref=log_... --confirm-no-effect
   ```

3. If Bachs confirms that no session or charge was created and no webhook remains unresolved, an operator may close the attempt with the evidence identifier. This cancels the unpaid order and releases its reservation transactionally:

   ```sh
   docker compose exec -T api node dist/admin-scripts/scripts/jobs/reconcile-bachs-payments.js --close-no-session-reference=AUR-ORDER --evidence-ref=log_... --confirm-no-session
   ```

Never retry or close an attempt when the provider evidence is incomplete or contradictory. Keep the reservation and escalate to Bachs support; do not create a replacement payment attempt or invent a new idempotency key. An order with a confirmed charge but no active stock reservation is recorded as `on_hold` with provider charge, amount paid, currency, fee attribution, payment method and refundability snapshot. Disable automatic fulfilment, preserve its audit history and route it for manual financial review. Refund execution must use a fresh provider inquiry.

## Scheduled jobs and worker deployment

The minute worker is a standalone Node.js process using the same built API package and runtime image. Build from the repository root with `pnpm --filter @auray/api build` (or build the Docker image using `apps/api/Dockerfile` and the repository root as context). Use clean build artifacts and update the worker and timer commands alongside the image during upgrades or rollbacks.

For managed hosting (including Pxxl and Railway), configure an always-on background process with the API runtime environment described in the [environment guide](../env-guide.md). Use the API runtime image or the built API package with its production dependencies, set the working directory to the API package root (`/app` in the image), and use this start command:

```sh
node dist/admin-scripts/scripts/workers/run-minute-jobs.js
```

Use one worker replica, a restart policy for unexpected exits, and a shutdown grace period sufficient to drain the active jobs. The worker needs no public port or HTTP health check; disable the API image's inherited HTTP health check for a worker container where the platform uses it. Verify that the host supports a continuously running process and the required shutdown behavior before use.

For individual scheduled invocations on managed hosting, run the following commands with the same working directory and appropriate job environment. Each command exits after a bounded run.

| Job | Command | Schedule |
| --- | --- | --- |
| SendByte outbox | `node dist/admin-scripts/scripts/jobs/dispatch-sendbyte-outbox.js --limit=50` | Every minute |
| Customer-auth cleanup | `node dist/admin-scripts/scripts/jobs/cleanup-customer-auth.js` | Every minute |
| Bachs reconciliation | `node dist/admin-scripts/scripts/jobs/reconcile-bachs-payments.js --limit=50 --summary-only` | Every minute |
| Product-media reconciliation | `node dist/admin-scripts/scripts/jobs/reconcile-product-media.js --limit=50` | Separate schedule, for example every minute, after the media rollout prerequisites below |

Choose the bundled worker or individual timers for the first three jobs and prevent overlapping invocations of each job. Media reconciliation has its own scheduler and requires R2 configuration and the [product media recovery prerequisites](#product-media-upload-recovery).

On a VPS, the existing API container and host cron/systemd timers remain the deployment model. Alternatively, supervise the worker command using the API build. The existing Compose topology remains sufficient.

## SendByte outbox dispatch

The API inserts order notifications into PostgreSQL but does not start a background dispatcher. Production must schedule the built dispatcher, customer-auth metadata cleanup and payment reconciliation in the API container. Use either the bundled minute worker as one supervised process, or separate host cron/systemd timers for each job. The worker schedules jobs independently, so a long-running dispatch or reconciliation cannot delay the next cleanup run. It allows one active run per job in a process, so run one worker instance. Separate host timers must prevent overlap for each script. Configure the API container with a dedicated cleanup database connection limited to one connection, a two-second connection timeout and a ten-second statement timeout. Cleanup uses bounded deletion batches of at most 500 rows, or 1,000 rate-limit buckets. The API container also needs `ADMIN_AUTH_ORIGIN`, `ADMIN_AUTH_ENCRYPTION_KEYS`, and `ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID` to resolve account-security challenge messages. For a separate dispatcher process, configure the same values and synchronize key rotation with the API as described in [Admin authentication](../security/admin-authentication.md). For example, after replacing the placeholder with the deployment's actual API container name:

```cron
* * * * * docker exec <api-container> node dist/admin-scripts/scripts/jobs/dispatch-sendbyte-outbox.js --limit=50
* * * * * docker exec <api-container> node dist/admin-scripts/scripts/jobs/cleanup-customer-auth.js
* * * * * docker exec <api-container> node dist/admin-scripts/scripts/jobs/reconcile-bachs-payments.js --limit=50 --summary-only
```

Each dispatch invocation claims one bounded batch and exits. Database row locks and attempt fencing protect overlapping invocations; the lease allows recovery after a worker exits unexpectedly. Dispatch reports aggregate counts separately for OTPs accepted by SendByte, OTPs durably settled in PostgreSQL, and accepted OTPs still awaiting durable settlement. Alert on any unsettled accepted OTP for operator reconciliation; the counters contain no recipient, OTP or provider-message identifier. Cleanup prints `retentionLagSeconds`, the maximum age past an eligible retention deadline across OTP ciphertext, OTP event/outbox metadata, challenges, sessions and rate-limit buckets. Alert when this value exceeds 60 seconds for two consecutive runs. Alert on failed cleanup invocations, terminal send failures or sustained backlog. The independent cleanup schedule must run at least once per minute. OTP delivery cleanup never removes non-OTP delivery events. `--retry-failed` requeues only eligible failed non-OTP notifications. Terminal OTP delivery errors are cancelled and their ciphertext is erased, so they are excluded from requeueing. After configuration or permission recovery, customers affected by terminal OTP delivery failures must request a fresh challenge. Transient provider errors are retried by subsequent scheduled runs. The API runtime image intentionally has no pnpm or TypeScript runner.

Release inventory only when Bachs confirms the entire checkout is terminal and the associated charge is conclusively failed with zero funds collected, or the checkout is terminal with an explicit no-payment state. An individual failed collection on an open checkout is not terminal. Successful collection, amount/currency mismatch, or a success webhook conflicting with an expiry snapshot must remain recoverable and must never silently acknowledge the success evidence.

## Product media upload recovery

New API versions reserve each media key in `product_media_orphans` before contacting R2 and use conditional create-only PUT (`If-None-Match: *`). Catalogue queries expose media only after PostgreSQL commits `storage_state='ready'`. An ambiguous or abandoned upload is hidden, then reconciled by writing an `application/x-auray-recovery-fence` object to the same key. R2 evaluates the conditional PUT at commit: once the fence write succeeds, any delayed new-protocol PUT cannot replace it. Fence rows and their R2 objects are retained; `fenced` means late conditional writes are fenced, not that the marker can be deleted. A timed-out or interrupted fence remains `pending` and is safe to retry.

Before deployment, take and verify a database backup and confirm the migration target. Apply the reviewed `0026_product_media_orphan_fences` migration only after `0025_product_deletion_lifecycle` is present. During the mixed-version window, disable Admin media uploads and removals: an old API can create a legacy upload after the migration backfill, and its unconditional PUT cannot be fenced safely. Roll out the API to every instance and verify that all old instances and in-flight requests are drained before re-enabling media changes. The new column defaults older API inserts to the `legacy` protocol. Keep the media reconciler disabled until that drain is complete; then run it as a one-shot scheduled job (for example, once per minute):

```sh
docker exec <api-container> node dist/admin-scripts/scripts/jobs/reconcile-product-media.js --limit=50
```

Monitor `scanned`, `fenced`, `deferred` and `manualReview`. Repeated runs are safe. `deferred` means a database upload lock is still active or R2 has not confirmed the fence/delete; rerun after the cause is resolved. A conditional object whose upload completed but whose R2 delete failed is retried with idempotent DELETE. If a confirmed fence is present but PostgreSQL cleanup failed, later runs retry removal of the hidden media row while retaining the marker. Fenced marker objects intentionally remain at their keys and are not catalogue media. Do not delete them as routine cleanup.

Migration backfill and the reconciler place in-flight records from the previous unconditional-PUT protocol in `manual_review`. Do not overwrite or delete those keys automatically: an older request may still complete after a client timeout and could replace a marker. Keep their database rows hidden in `deleting`, keep product deletion blocked where applicable, and escalate for provider evidence. If finality of an old request cannot be proven, leave it unresolved; this system cannot safely infer completion from a timeout, abort, HEAD miss or elapsed wall time. This limitation does not apply to uploads created by the conditional protocol.

## Customer profile rollout

Follow the staged migration, API drain, dry-run, bounded batch, reconciliation, and read-enable procedure in [Customer records and owner API](../features/customer-management.md). Migration `0028_customer_records` only expands the schema; it does not populate customers. Keep `CUSTOMERS_READS_ENABLED` unset or false during backfill, and set it to `true` only after the final sweep confirms every placed order is linked and historical snapshots are unchanged. The backfill is a separately authorized, one-shot operator procedure required during the applicable customer migration rollout; it may be run in production only as part of that rollout. Do not invoke it automatically at API startup, from a migration, or during unrelated deployment operations. Rehearse on isolated synthetic PostgreSQL data, and do not run it as part of automated test suites.

# MCP foundation deployment prerequisites

The MCP server is opt-in and remains unavailable until `MCP_ENABLED=true`. While disabled, MCP-specific settings are ignored by API startup and no MCP/OAuth routes are mounted. When enabled, the OAuth issuer must use a path namespace separate from `/mcp`, `/v1`, `/health`, `/ready`, and `/.well-known`; for example, use `/oauth`. Before enabling it on a deployment:

- Confirm a verified database backup and apply the full reviewed MCP migration chain through `0035_aberrant_zombie.sql` with the deployment's migration process before any separately authorized MCP write activation. Migrations seed owner access and the owner write gate as disabled. Do not run migrations from application startup.
- Configure `MCP_RESOURCE_URI` as the exact public HTTPS resource URI (the deployed `/mcp` endpoint) and `MCP_OAUTH_ISSUER` as the exact public HTTPS issuer URI with a non-root path and no trailing slash. Publish the protected-resource metadata path `/.well-known/oauth-protected-resource/mcp` and the path-aware OAuth metadata path `/.well-known/oauth-authorization-server/<issuer-path>` through the API proxy. Route the issuer path and `/mcp` to the same API service.
- Store `MCP_OAUTH_JWKS` as one to three unique private signing JWKs and `MCP_COOKIE_KEYS` as one current and optionally one previous 32-byte base64url key in the deployment secret manager. Keep these separate from Admin authentication keys. Rotate by adding the next key, allowing outstanding short-lived tokens/cookies to expire, then removing the old key; never log either secret.
- Set `ADMIN_AUTH_ORIGIN` to the exact public Admin origin. If browser-based MCP clients are permitted, configure `MCP_ALLOWED_ORIGINS` with their exact Origins. Requests without an Origin are permitted for native clients; any supplied Origin must match the configured allowlist.
- The API trusts forwarded HTTPS details only from the configured Caddy ingress. Caddy must overwrite `X-Forwarded-Host` from the matched request host and `X-Forwarded-Proto` from its TLS request scheme; keep the API reachable only through that trusted ingress and do not forward caller-supplied proxy headers.
- Keep `MCP_EXTERNAL_WRITES_ENABLED=false` and `MCP_WRITE_CAPABILITIES` empty. Owner access and owner write gate also default off. Keep write access disabled until the deployed transport, OAuth configuration, selected clients and owner acceptance have been verified.
- For any separately approved future activation, stage `MCP_EXTERNAL_WRITES_ENABLED=true` with only reviewed capability names in `MCP_WRITE_CAPABILITIES`, then enable owner access and the owner write gate through authenticated Admin. Consent offers only scopes for currently enabled capabilities. Keep refund initiation excluded. To stop writes, disable the owner write gate in Admin first, which invalidates unexecuted actions. Then set `MCP_EXTERNAL_WRITES_ENABLED=false` and remove the capability allowlist during the normal deployment process. Preserve action/audit records for investigation. Do not delete idempotency rows or retry uncertain actions as rollback.

These checks document safe defaults and recovery for a future, separately authorized deployment. They do not establish production/client interoperability. Verify the actual proxy, TLS, secret delivery, database migration and owner authorization configuration as part of any deployment that enables MCP; local tests and source review do not establish those deployment facts.

# Managing conversational execution authority

Granting `actions:delegate` is a per-integration owner decision made in the existing OAuth consent screen, with fresh password/TOTP verification. It is separate from read access and mutation scopes, and requires at least one business mutation permission. Existing read-only integrations do not receive it automatically. The authenticated MCP management page can reduce scopes or revoke the integration; removing the delegation scope increments the grant version and invalidates unexecuted actions. Keep deployment allowlisting, the owner write gate and emergency disable unchanged. A client confirmation prompt is not a server-verifiable approval artifact, so review the delegated trust implications before granting this scope.
