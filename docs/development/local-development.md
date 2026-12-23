# Development

## Prerequisites and local environment

Use Node.js 24, pnpm 10.20.0 and PostgreSQL 18. API-only local configuration belongs in the ignored `apps/api/.env.local`; process environment values take precedence. The API loads this file only outside production, tests and CI. Storefront and Admin configuration belongs in their own ignored local environment files. Never commit local credentials or real customer data.

For the full variable reference, environment loading behavior, secret generation and production/staging checklist, see the [environment configuration guide](../env-guide.md).

## Local PostgreSQL setup

For the dedicated Docker development database, set a unique random `AURAY_LOCAL_DB_PASSWORD`, `DATABASE_URL`, and `AURAY_TEST_DATABASE_URL` in `apps/api/.env.local`. Start PostgreSQL and create the isolated integration-test database once:

```powershell
docker compose -p auray-local-db --env-file apps/api/.env.local -f infra/compose.local-db.yml up -d --wait postgres
docker compose -p auray-local-db --env-file apps/api/.env.local -f infra/compose.local-db.yml exec -T postgres createdb -U auray_dev -O auray_dev auray_test
```

The Compose service creates the persistent `auray_dev` database and publishes PostgreSQL only on loopback port `5433` (`127.0.0.1:5433` on Windows, `5432` inside the container). It uses the separate `auray_local_db_data` volume and does not start the production-like stack. `auray_test` is reserved for destructive integration tests; the test harness clears application tables there. Never point tests at the persistent development database.

## Admin and database timeout hierarchy

Admin BFF requests allow 30 seconds for an API response. On the self-hosted Caddy path, the Admin proxy waits up to 35 seconds for Next.js so the BFF can finish and return its response. The Vercel Admin API route functions have a 40-second maximum duration. These outer deadlines leave time for response handling after the BFF's API request deadline.

The API's PostgreSQL pool uses a 20-second `connectionTimeoutMillis` to bound connection establishment/acquisition. This is separate from SQL execution time. The readiness probe has a 10-second `query_timeout` for its `select 1`; that probe timeout does not set a general timeout on commerce or analytics SQL statements. A request may therefore spend time acquiring a connection and then execute SQL within the BFF's remaining 30-second budget. None of these limits triggers an automatic write retry.

## Admin analytics deployment prerequisites

The Admin Business Overview requires compatible API and Admin builds with the authenticated analytics routes. The deployed database must have the reviewed migrations required by the enabled features, including `0028_customer_records` and `0029_inventory_low_stock_threshold` where applicable.

Customer analytics remain unavailable unless the API environment sets `CUSTOMERS_READS_ENABLED` to the exact string `true`. Keep the gate disabled until customer associations have been reconciled. The inventory warning threshold defaults to 5 and is editable in Admin Settings.

For a new development database, verify `DATABASE_URL` targets `auray_dev` and that `DATABASE_MIGRATION_URL` (when set) reaches that same database, even if it uses a different role or password. Only then apply schema migrations before bootstrapping the owner and publishing the approved bundle through Admin:

```powershell
pnpm --filter @auray/api db:migrate
```

After migrations, bootstrap the owner, sign into Admin, and publish the complete approved five-document bundle through Policies. The former hash-pinned single-document activation command has been retired and cannot activate the historical business-policy file. Checkout remains unavailable until an owner publishes the initial bundle. See the [policy publication procedure](../features/policy-versioning.md#owner-publication-procedure) for empty and already-active databases.

Generate migrations from the schema and review the SQL before applying a change:

```bash
pnpm --filter @auray/api db:generate -- --name describe_change
pnpm --filter @auray/api db:migrate
```

Customer backfill is a separately authorized, one-shot operator procedure required during the applicable customer migration rollout; it is never run automatically by API startup or a migration, or during unrelated deployment operations. Rehearse it on isolated synthetic PostgreSQL data with `pnpm --filter @auray/api customers:backfill --dry-run --limit=25`; see [customer management rollout](../features/customer-management.md). Customer list/detail reads remain disabled unless `CUSTOMERS_READS_ENABLED=true` is set after reconciliation.

`db:migrate` applies checked-in forward migrations to `DATABASE_MIGRATION_URL` when set, otherwise to `DATABASE_URL`; it does not create the PostgreSQL server or database. Use the direct PostgreSQL endpoint for providers whose pooler does not support migration operations. Before every migration, compare the runtime and migration connection targets and confirm the same intended database. Different credentials are acceptable only when the database and provider project/branch are the same. For production, take and verify a backup before proceeding. Recovery uses a separate restore database and the deployment procedure in [operations](../operations/deployment-and-recovery.md) and [`infra/backup/README.md`](../../infra/backup/README.md); do not use destructive reverse SQL against live commerce records.

## Owner and Admin setup

A fresh database has no owner account, business settings, categories or products. Supply the actual initial owner email and password through the interactive PowerShell prompt, after migrations:

```powershell
$env:ADMIN_BOOTSTRAP_EMAIL = Read-Host 'Owner email'
$securePassword = Read-Host 'Initial owner password' -AsSecureString
$env:ADMIN_BOOTSTRAP_PASSWORD = [System.Net.NetworkCredential]::new('', $securePassword).Password
pnpm --filter @auray/api admin:bootstrap
Remove-Item Env:ADMIN_BOOTSTRAP_EMAIL, Env:ADMIN_BOOTSTRAP_PASSWORD
Remove-Variable securePassword
```

The owner completes mandatory TOTP enrollment at first sign-in. For local Admin-to-API authentication, set `ADMIN_AUTH_ORIGIN` in `apps/api/.env.local` to the same origin as `ADMIN_PUBLIC_ORIGIN` in `apps/web/admin/.env.local`. The Admin BFF key ID/value must match the API's `ADMIN_BFF_KEYS` keyring. TOTP encryption keys and the client-ID and trusted-proxy HMAC keys must be configured separately. Keep `ADMIN_API_PRIVATE_NETWORK_VERIFIED=false` for localhost; production verification is a separate deployment requirement. See [`docs/security/admin-authentication.md`](../security/admin-authentication.md) and [`apps/web/admin/README.md`](../../apps/web/admin/README.md).

## API scripts

The scripts under [`apps/api/scripts`](../../apps/api/scripts/) are grouped by purpose.

| Directory | Responsibility |
| --- | --- |
| `workers/` | Long-running minute worker that launches the three recurring jobs independently. |
| `jobs/` | Bounded one-shot outbox dispatch, customer-auth cleanup, payment reconciliation and separately scheduled media reconciliation. |
| `setup/` | Initial owner bootstrap. Policy publication is performed through authenticated Admin. |
| `maintenance/` | Operator-controlled customer backfill, admin recovery and auth encryption rotation. |
| `development/` | Local webhook listeners, SendByte secret helper and Bachs sandbox checkout utility. |

Existing `pnpm --filter @auray/api` command names are retained. The API script build preserves these subdirectories under `apps/api/dist/admin-scripts/scripts/`. Production scheduling uses the compiled worker and job files as described in [operations](../operations/deployment-and-recovery.md#scheduled-jobs-and-worker-deployment). Setup, maintenance and sandbox utilities continue to use their controlled source commands; the PowerShell secret helper is at `apps/api/scripts/development/set-sendbyte-webhook-secret.ps1`.

## Run the applications

```bash
pnpm install --frozen-lockfile
pnpm dev
```

This starts the standalone apps together: storefront at `http://localhost:3000`, Admin at `http://localhost:3001`, and API at `http://localhost:4000` (`/health` is the liveness route, `/ready` checks PostgreSQL). You can also start them separately with `pnpm --filter @auray/storefront dev`, `pnpm --filter @auray/admin dev`, and `pnpm --filter @auray/api dev` in separate terminals.

Storefront and Admin use the NestJS API at runtime and fail with a configuration/service error when required API settings are missing. Configure the storefront API origin and the Admin BFF/API credentials as described in each app's README. Automated tests may use isolated synthetic fixtures and injected adapters; no runtime environment flag can select synthetic business data. The browser apps never connect to PostgreSQL directly.

## Tests and verification

From the repository root:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:contracts
pnpm verify:workspace
```

Current automated coverage includes:

- **API:** unit and HTTP tests plus PostgreSQL integration tests for migrations, transaction/concurrency invariants, checkout, inventory, admin authorization, payments, policy versioning, notifications and persistence. Set `AURAY_TEST_DATABASE_URL` to the isolated local `auray_test` database before running `pnpm --filter @auray/api test`; the harness rejects other database names.
- **Storefront:** unit and interaction tests, fixture-backed customer journeys, live API contract fixtures, private receipt behavior and bounded live/site smoke commands. `smoke:live` is read-only and does not create an order or payment.
- **Admin:** unit and interaction tests for owner screens and BFF boundaries, plus an optional Playwright browser suite. CI exercises the Caddy-to-signer-to-BFF HTTP trust boundary without running the optional Playwright suite.
- **Workspace:** public API fixture contracts, brand assets, Compose/Caddy topology, admin proxy signing, and encrypted backup/restore script checks.

The GitHub Actions workflows run applicable lint, TypeScript, tests and builds; API CI provisions isolated PostgreSQL. Browser E2E, owner UAT, provider-account operations, live email/media delivery and client deployment verification are separate evidence. Passing CI does not prove production readiness. Record externally verified operational requirements and limitations in the relevant [provider](../integrations/provider-adapters.md) and [operations](../operations/deployment-and-recovery.md) guides.

Use `pnpm --filter @auray/<app> <command>` for focused checks. Admin browser QA is `pnpm --filter @auray/admin test:e2e`; install its browser with `pnpm --filter @auray/admin exec playwright install chromium` if needed. It uses synthetic fixtures and is not owner UAT.

Tests are grouped by functional domain under each application's `test/` directory. See [test directory organization](../testing/testing-and-verification.md#test-directory-organization) for recursive discovery, shared support files and the independent compiled-script check.

## Engineering workflow

Both Next.js apps use Tailwind CSS v4 with `@tailwindcss/postcss`. Brand assets and tokens come from [`packages/brand`](../../packages/brand/), with guidance in [`BRAND.md`](../../BRAND.md) and [`DESIGN.md`](../../DESIGN.md). Follow root [`AGENTS.md`](../../AGENTS.md) for branch, review and verification rules. Use short-lived task branches; `main` is the only permanent branch.

# MCP foundation

MCP is disabled by default for local development (`MCP_ENABLED=false`). External writes also default off (`MCP_EXTERNAL_WRITES_ENABLED=false`) and the capability allowlist is empty (`MCP_WRITE_CAPABILITIES=`). Its optional environment variables are listed in `apps/api/.env.example`. To exercise the OAuth transport locally, use isolated test keys and exact loopback HTTPS origins supported by the development proxy; never copy deployed signing or cookie keys into a developer environment. When explicitly configured, the server can register scoped business reads and the supported write tools, with owner approval for sensitive actions. Refund initiation remains blocked. See [MCP architecture](../integrations/mcp-architecture.md) and [MCP security](../security/mcp-security.md) for the gates and capability limits.
