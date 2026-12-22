# Testing and verification

## Automated checks

The four GitHub Actions workflows run the checks appropriate to each area:

- **API:** lint, TypeScript checks, unit/HTTP tests, PostgreSQL integration tests and build. CI provisions a dedicated PostgreSQL 18 database.
- **Admin:** lint, TypeScript checks, unit/interaction tests and build, plus a focused HTTP integration test through the production Caddy configuration, admin-proxy signer and actual BFF routes.
- **Storefront:** lint, TypeScript checks, unit/interaction tests and build.
- **Workspace:** package/lockfile verification, public API contract fixtures, brand checks, backup/restore script verification, admin-proxy tests and production Compose/Caddy configuration checks.

Run relevant commands on the current revision and report actual results. Root commands are `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:contracts`, and `pnpm verify:workspace`. API PostgreSQL integration tests require `AURAY_TEST_DATABASE_URL` to point to the isolated `auray_test` database; the harness refuses other database names. Never use development or production data in test suites.

## Test directory organization

Each application keeps its tests under `test/`, grouped by functional domain. Place a new test with the domain it exercises and shared fixtures or setup under `test/support/`.

| Application | Test directories |
| --- | --- |
| [API](../../apps/api/test/) | `auth`, `analytics`, `catalogue`, `commerce`, `customers`, `inventory`, `providers`, `mcp`, `jobs`, `database`, `http`, `settings`, `support` |
| [Admin](../../apps/web/admin/test/) | `auth`, `catalogue`, `customers`, `dashboard`, `orders`, `fulfilment`, `refunds`, `policies`, `settings`, `mcp`, `components`, `support` |
| [Storefront](../../apps/web/storefront/test/) | `catalogue`, `cart`, `checkout`, `customer`, `receipt`, `policy`, `seo`, `components`, `contracts`, `journeys`, `support` |

The existing package `test` commands discover nested `*.test.ts` files (and `*.test.tsx` for web apps) with Node.js 24 on Windows and Linux. The API and Admin keep serial test execution. Storefront uses its existing test TypeScript configuration and static asset import hook in `test/support/register-assets.mjs`. Normal discovery excludes support modules without a test suffix.

The API's independent compiled-script check runs after the build:

```sh
pnpm --filter @auray/api build
node --test apps/api/test/jobs/script-build.test.mjs
```

The Admin browser suite remains under `apps/web/admin/e2e/` and uses `test:e2e`. The focused real-Caddy HTTP integration uses `apps/web/admin/test/auth/admin-proxy-trust-e2e.test.tsx` with the CI-specific fixture configuration.

## Coverage in the current suites

- **API and PostgreSQL:** owner authentication and authorization; gated customer OTP/session authentication and shared rate limits; policy draft/publication and acceptance; guest checkout and private order access; transactional inventory reservation under concurrency; payment initiation/reconciliation and webhook idempotency; refunds; fulfilment; catalogue/media and business settings; transactional notification outbox; and migration behavior. Customer-auth integration tests use isolated PostgreSQL for persistence, single-use verification, rate limiting and lock-sensitive expiry behavior. SendByte delivery is tested through injected adapters, not live provider sends.
- **Customer records:** Unicode/contact normalization, deterministic three-field matching and conflicts, sorted contact locks, owner BFF paths, and bounded backfill argument handling. PostgreSQL rehearsal should use isolated synthetic records; verify migration preservation, backfill restart/concurrency, correction audits, and exact paid/refund metrics before rollout.
- **Storefront:** catalogue/cart/checkout/policy/receipt behavior, passwordless customer verification, safe post-login destinations, paginated customer order history, order detail and receipt rendering, guest claim BFF behavior, isolated fixture-backed journeys, live API contract fixtures, token privacy, and bounded SEO pagination.
- **Geography and shopper-IP proof:** ISO dataset counts, aliases, Nigerian subdivision identifiers and hierarchy; searchable country and dependent subdivision selectors; rotating, fresh request-bound checkout-IP proof validation; unsigned forwarding-header rejection. These tests do not replace isolated Caddy ingress verification.
- **Admin:** owner interactions and BFF routing for authentication, catalogue, variants/stock, media, orders, refunds, fulfilment, policies and business settings. Test-only injected adapters and fixtures support deterministic interaction tests. The suite also checks proxy trust boundaries.
- **Operations/workspace:** Compose/Caddy network configuration, signed admin proxy behavior, public API fixture synchronization, and backup/restore script safety. The backup-drill fixture under `infra/backup/fixtures/` may only be applied to the disposable stack in `infra/compose.backup-drill.yml`.

Coverage is not exhaustive for every browser, provider or deployment scenario. Unit and fixture-backed tests do not prove provider-account behavior, production networking, inbox placement, live media delivery or owner acceptance.

## Browser and external verification

Admin Playwright tests are available with `pnpm --filter @auray/admin test:e2e`; they run locally against synthetic fixtures and are not part of every PR check. Use the existing Playwright CLI for focused Storefront desktop, mobile and keyboard checks with synthetic responses. Storefront smoke commands are documented in [`apps/web/storefront/README.md`](../../apps/web/storefront/README.md); the live API smoke is read-only.

Automated tests do not establish production merchant capabilities, deployed DNS/WAF/origin restrictions, external webhook delivery, backup scheduling/restore, monitoring, or owner UAT. Verify these separately using [`docs/integrations/provider-adapters.md`](../integrations/provider-adapters.md), [`docs/operations/deployment-and-recovery.md`](../operations/deployment-and-recovery.md), and [`infra/backup/README.md`](../../infra/backup/README.md).

## PR evidence

Describe changed behavior, tests added, commands actually run, results, risks, and unresolved external dependencies. Do not claim CI or tests pass unless observed on the current PR revision. Automated checks do not imply production readiness or approval to change product requirements.
