# Development

## Local prerequisites
Node.js 24, pnpm 10.20.0, and PostgreSQL 18. Put API-only local settings in the ignored `apps/api/.env.local`; supplied process environment values take precedence. Local settings load only outside production, test, and CI environments. Create a dedicated `auray_dev` database/user and separate disposable `auray_test` database/user only after verifying the local PostgreSQL instance and ownership. Never point integration tests at the persistent development database: the API integration harness clears application tables in `auray_test`.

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
