# Verification and test standard

## Build gates
Each PR requires applicable lint, TypeScript checks, focused tests and builds. All four GitHub Actions checks must pass on the current PR revision; never infer that scaffold tests cover unimplemented commerce functionality.

## Domain tests expected as functionality lands
- **Inventory:** concurrent last-unit reservations; duplicate releases; variant availability; no negative stock; correct item snapshots.
- **Checkout/policies:** required email/phone/address, server-side price validation, unauthorized cart manipulation and idempotency; owner draft/preview/publish, only active policy displayed publicly, immutable historic versions, correct order acceptance timestamps and rejection of stale acceptance when the active version changes.
- **Payments/refunds:** signature verification, wrong amount/currency, duplicated/out-of-order/late Bachs events, underpayment, dispute, post-outage reconciliation, exactly-once stock consumption; owner-only refund initiation, amount/currency/refundable-balance constraints, duplicate submission/idempotency, provider pending/success/failure reconciliation and audit preservation. Refund API functionality is subject to Bachs sandbox validation.
- **Email:** SendByte stable idempotency keys, outbox transaction atomicity, retries with lease, signed webhooks, provider downtime never reverting payment.
- **Admin:** secure session creation/revocation/inactivity, authorization enforcement through API, CSRF/origin checks, login throttling, audit.
- **Guest:** token expiry/revocation, order reference not authorization, no private caching or token leakage.
- **Media:** constrained R2 uploads, type/size verification, authorization and safe object naming.
- **Admin media and stock interactions:** deterministic tests for a stale inventory refresh completing after a newer stock save; metadata and stock saves sharing a per-variant exclusion window; stock Enter submitting only the stock form; an initial media read completing after an upload; upload/reorder/delete serialization; alt-text edits made during a pending save; delete failure feedback remaining visible in its confirmation dialog; and preview/object URL ownership across list, remount, metadata update and delete. These UI tests do not replace API authorization, R2 validation or PostgreSQL reservation concurrency tests.
- **Operations:** independent deploy rollback/smoke checks, backup restore evidence, origin restriction and reconciliation recovery.

The COD-414 synthetic PostgreSQL restore fixture and integrity assertions are under `infra/backup/fixtures/`. Apply them only to the disposable backup-drill stack in `infra/compose.backup-drill.yml`; do not reuse development, integration-test or production databases.

## Required test environment discipline
Use a real isolated PostgreSQL instance for transaction/concurrency/migration integration tests. Bachs and SendByte tests start in sandboxes with synthetic customer data. Production credentials and customer data are not test fixtures.

## Admin CI and browser E2E
Admin lint, typecheck, unit and interaction tests run automatically in the `admin-checks` workflow. This suite includes the lightweight HTTP proxy trust-boundary integration test. CI also runs a focused Node HTTP integration test through the production Caddy configuration, admin-proxy signer and actual admin BFF routes, plus the signer unit tests and the workspace checks for production Compose network isolation and the rendered Caddy route.

Playwright browser E2E tests remain available through `pnpm --filter @auray/admin test:e2e` for local QA or explicit verification, but do not run automatically on every push or pull request. Passing CI is evidence for the automated checks only; it is not owner UAT, production deployment verification or production acceptance.

## PR evidence
Include commands actually run, outcomes, changed behaviour, tests added and provider dependencies. Open questions must be classified as missing external evidence, not a presumed reopening of approved architecture.
