# Development

## Local prerequisites
Node.js 24, pnpm 10.20.0, and PostgreSQL 18. Put API-only local settings in the ignored `apps/api/.env.local`; supplied process environment values take precedence. Local settings load only outside production, test, and CI environments. For a dedicated Docker development database, set a unique random `AURAY_LOCAL_DB_PASSWORD` and matching `DATABASE_URL` / `AURAY_TEST_DATABASE_URL` values in that ignored file, then start only the isolated database service:

Start the database and create `auray_test` once:

```bash
docker compose -p auray-local-db --env-file apps/api/.env.local -f infra/compose.local-db.yml up -d --wait postgres
docker compose -p auray-local-db --env-file apps/api/.env.local -f infra/compose.local-db.yml exec -T postgres createdb -U auray_dev -O auray_dev auray_test
```

This uses a separate `auray_local_db_data` volume and binds PostgreSQL only to loopback port `5433`. It does not start or reuse the production-like Compose stack. The API database role is `auray_dev`; the persistent development database is `auray_dev`, while destructive integration tests must use the separate `auray_test` database. Never point integration tests at the persistent development database: the API integration harness clears application tables in `auray_test`.

For a new development database, apply the schema and activate the initial pinned policy before testing checkout:

```powershell
pnpm --filter @auray/api db:migrate
pnpm --filter @auray/api policy:activate-initial
```

Both commands use `DATABASE_URL` from `apps/api/.env.local` (or the supplied process environment), so verify it targets the intended `auray_dev` database first. The activation command manually publishes the owner-approved text in `docs/business-policy.md` as version 1 and sets it active. It is idempotent and does not run automatically during API startup or migrations. The separate `auray_test` database is for integration tests only; do not initialize the persistent development policy against it.

For local Admin-to-API authentication, keep `ADMIN_AUTH_ORIGIN` in `apps/api/.env.local` equal to `ADMIN_PUBLIC_ORIGIN` in `apps/web/admin/.env.local`. The `ADMIN_BFF_KEY_ID` and 32-byte base64url `ADMIN_BFF_KEY` in the Admin file must identify the same key in the API's `ADMIN_BFF_KEYS` JSON keyring. Configure a separate active 32-byte base64url key in `ADMIN_AUTH_ENCRYPTION_KEYS` / `ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID` for local TOTP secret encryption. Generate the Admin client-ID and trusted-proxy HMAC keys separately. Keep these values in ignored local files only. Set `ADMIN_API_PRIVATE_NETWORK_VERIFIED=false` for localhost; loopback development does not verify the production private-network boundary.

The fresh local database has no owner account, business settings, active policy, categories or products. Do not invent owner credentials or business content. When the actual owner supplies an initial email and password, the single-owner bootstrap procedure is:

```powershell
$env:ADMIN_BOOTSTRAP_EMAIL = Read-Host 'Owner email'
$securePassword = Read-Host 'Initial owner password' -AsSecureString
$env:ADMIN_BOOTSTRAP_PASSWORD = [System.Net.NetworkCredential]::new('', $securePassword).Password
pnpm --filter @auray/api admin:bootstrap
Remove-Item Env:ADMIN_BOOTSTRAP_EMAIL, Env:ADMIN_BOOTSTRAP_PASSWORD
Remove-Variable securePassword
```

The owner must complete mandatory TOTP enrollment at first sign-in. The initial database setup above activates the pinned policy. If an environment has no active policy, the owner can also initialize it in Admin → Policies by saving the complete owner-approved text as a draft, inspecting its preview, then selecting **Review publication** and confirming **Publish initial policy**. The API creates version 1 and records the owner and publication in its audit log. Checkout remains unavailable until a policy is active. Later policy edits use the same draft, preview and publish workflow.

## Start applications

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm --filter @auray/storefront dev  # http://localhost:3000
pnpm --filter @auray/admin dev       # http://localhost:3001
pnpm --filter @auray/api dev         # http://localhost:4000/health
```

`pnpm dev` runs all three independently deployable applications. Configure and verify the API database before starting database-backed workflows. A local Windows PostgreSQL service does not require Docker.

## Verification

```bash
pnpm verify:workspace
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Use `pnpm --filter @auray/<app> <command>` for a focused check. GitHub Actions runs independent checks with the committed frozen pnpm lockfile. The scaffold tests cover simple route/page output, not commerce or security features.

## Styling

Both standalone Next.js apps use **Tailwind CSS v4.3.4**, with the official `@tailwindcss/postcss` integration and local `postcss.config.mjs` files. Their global styles import `tailwindcss`, and Tailwind utility classes are the default styling approach. Brand tokens, fonts, logos and icons come from the `@auray/brand` workspace package (`packages/brand/`), documented in root `BRAND.md`; never hard-code brand values in an app. Use custom CSS only when justified.

## Environments
Only sanitized `.env.example` files belong in Git. API runtime, Drizzle and API operator scripts use `apps/api/.env.local` for local development. Explicit process values take precedence, and CI/production do not load this developer file. Generate migrations from the schema and review their SQL before applying them:

```bash
pnpm --filter @auray/api db:generate -- --name describe_change
pnpm --filter @auray/api db:migrate
pnpm --filter @auray/api test
```

`db:migrate` applies checked-in migrations to the configured `DATABASE_URL`; it is a manual developer command and never runs on API startup. First verify target host, database, owner and migration history; do not assume the sample database already exists. The integration test applies migrations twice to verify repeatability and enforces that its target is the local `auray_test` database. Drizzle migrations are forward-only: before a production migration, take and verify a database backup; recovery means restoring that backup into a separate database, validating it, and switching the application only through the deployment runbook. Do not use destructive reverse SQL against live commerce records.

## Git workflow
Follow the branch naming, review, and merge rules in the root [`AGENTS.md`](../AGENTS.md). `main` is the only permanent branch; run and report the relevant real checks before requesting review.

## Dependency policy
Use Node 24 and pnpm 10.20.0. Update and commit the root `pnpm-lock.yaml` whenever a dependency changes. CI uses `pnpm install --frozen-lockfile`. Pin GitHub Actions to full reviewed commit SHAs.

## Database testing
Use the isolated local PostgreSQL `auray_test` database for Drizzle migration/inventory/payment concurrency tests. Set `AURAY_TEST_DATABASE_URL` to that database before running `pnpm --filter @auray/api test`; the integration harness rejects any other database name. Document the target DB, backup and rollback plan before production migrations. To run the bounded Bachs reconciliation worker once, use `pnpm --filter @auray/api payments:reconcile -- --limit=50`. Manual session adoption requires all of `--adopt-reference`, `--session-id`, and `--confirm-adopt`; first verify the session in Bachs independently. Never print provider payloads or credentials.

Before any database mutation, check the PostgreSQL listener with `pg_isready -h 127.0.0.1 -p <port>` and verify the target identity with a read-only query. For Windows local startup, use separate PowerShell terminals for API, storefront and admin commands above. The Admin still uses development preview adapters until the Phase 2 integration work; its preview does not demonstrate persistent owner operations.
