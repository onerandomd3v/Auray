# Auray API

NestJS modular-monolith REST API on port 4000. The API is authoritative for catalogue data, prices, inventory, checkout, payment and refund state, guest-order access, policy acceptance, owner authentication, business settings, fulfilment, audit history and notification delivery state. It persists business data in PostgreSQL through Drizzle ORM.

## Main route groups

- Public catalogue reads: `/v1/catalog/**`.
- Current published policy: `GET /v1/policies/current`.
- Guest checkout, payment initiation and private order reads: `/v1/checkouts/**`, `/v1/guest/orders/**`.
- Bachs and SendByte signed callbacks: `/v1/webhooks/bachs`, `/v1/webhooks/sendbyte`.
- Owner authentication, catalogue/media/stock, orders, refunds, fulfilment, policy and settings: `/v1/admin/**`. These routes require the BFF transport key, a live owner session and endpoint-specific authorization; mutations also require the configured origin and CSRF controls.
- Liveness: `GET /health`; database readiness: `GET /ready`.

The API never sets browser cookies. The Admin BFF owns the browser session boundary and calls fixed API routes using server-only credentials. The API independently validates authorization. Guest order links use private read-only tokens; order references alone are not credentials. Contact correction and guest-link recovery remain unavailable until the required owner-approved authorization and handoff procedures exist.

## Business and provider boundaries

PostgreSQL transactions enforce idempotent checkout, exact order snapshots, policy-version acceptance, variant-level stock reservation and reconciliation. Provider calls happen outside database transactions. Bachs confirms product payment; browser redirects and webhook payloads alone never establish payment. Delivery is quoted and recorded as an off-site payment observation and is not collected by this API. Email is queued transactionally and dispatched by a separate scheduled command. Product media is validated and stored through the object-storage adapter.

The public storefront contract is documented in [`docs/api/public-commerce-api.md`](../../docs/api/public-commerce-api.md). Security and policy invariants are in [`docs/security/security-boundaries.md`](../../docs/security/security-boundaries.md), [`docs/features/guest-order-lifecycle.md`](../../docs/features/guest-order-lifecycle.md), and [`docs/features/policy-versioning.md`](../../docs/features/policy-versioning.md). Provider configuration and verification limits are in [`docs/integrations/provider-adapters.md`](../../docs/integrations/provider-adapters.md).

## Local setup and commands

Use the repository's [development guide](../../docs/development/local-development.md) for PostgreSQL setup, migrations, initial policy activation, owner bootstrap and environment configuration. Useful API commands from the repository root:

```bash
pnpm --filter @auray/api dev
pnpm --filter @auray/api lint
pnpm --filter @auray/api typecheck
pnpm --filter @auray/api test
pnpm --filter @auray/api build
```

The API test suite contains unit/HTTP tests and PostgreSQL integration tests. Set `AURAY_TEST_DATABASE_URL` to the isolated local `auray_test` database before running it; never use the persistent development or production database for integration tests. CI provisions a separate PostgreSQL service for this suite.

Tests are grouped by domain under `test/`; the package test command discovers nested `*.test.ts` files and runs them serially. The independent compiled-script entry-point check is `node --test apps/api/test/jobs/script-build.test.mjs` from the repository root after building the API. See the [testing guide](../../docs/testing/testing-and-verification.md#test-directory-organization).
