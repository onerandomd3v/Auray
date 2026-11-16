# Auray API

NestJS modular-monolith REST API. Public catalogue, current-policy reads, guest checkout preview/order creation, and read-only guest-order status are implemented.

The active published policy is available without an admin session at `GET /v1/policies/current`. Checkout acceptance is an internal transaction service for COD-395; it has no public mutation endpoint.

## Initial policy activation

After applying migrations, the owner-approved initial policy can be activated explicitly with `pnpm --filter @auray/api policy:activate-initial`. This command requires a configured `DATABASE_URL`, checks the pinned contents of `docs/business-policy.md`, and is never run automatically at API startup. See [`docs/policy-versioning.md`](../../docs/policy-versioning.md) for the COD-395 transaction contract and COD-407 integration boundary.

## Catalogue routes

The API serves the public catalogue at `GET /v1/catalog/categories`, `GET /v1/catalog/products`, and `GET /v1/catalog/products/:slug`. Public list routes use opaque keyset cursors (`limit` defaults to 24 and is capped at 100); filters, ordering and page selection run in PostgreSQL, then images and variants are loaded in batches for the page. Product size, color and availability filters must match the same active variant. Products are limited to published products in active categories; responses expose active variants, NGN prices in integer kobo, and only `in_stock`/`out_of_stock` availability.

Management routes are under `/v1/admin/catalog`: category create/read/update routes without deletion; product create/read/update plus a filtered, keyset-paginated list (`limit`, `cursor`, `q`, `categoryId`, `status`); product lifecycle at `PATCH /products/:id/status`; and variant read/create/update routes. These routes intentionally fail closed with `401 UNAUTHORIZED` until COD-385 provides a verified session, owner/MFA and CSRF/origin authorizer. The `CatalogueOwnerAuthorizer` DI token in `src/catalogue/owner-auth.ts` is the integration seam. It returns the verified owner principal for future audit attribution; the only permitted owner ID is the schema's single-owner ID `1`. Do not treat these endpoints as operationally authenticated before that integration is completed.

Variant management may set `onHand`; it never writes or releases `reserved` stock. Media uploads and storage-provider operations are not provided here.

## Variant stock reservations

`InventoryReservationService` is an internal domain service exported by `InventoryModule`; COD-390 adds no public reservation or stock-mutation route. `on_hand` is recorded physical inventory, `reserved` is inventory held for outstanding reservations, and `available = on_hand - reserved`. A reserve changes only `reserved`; a verified consumption decrements both `on_hand` and `reserved`; a release decrements only `reserved`. Active reservations are the only automatically releasable/consumable state. `on_hold` remains unavailable for sale and requires explicit reconciliation; this service never changes it automatically.

New reservations require a `priced` checkout attempt and a cart within the OpenAPI limits (1–50 lines, quantity 1–99); duplicate variant IDs are rejected after UUID case normalization. The transaction locks the checkout attempt first as the idempotency/lifecycle mutex, then eligible products, categories, variants and stock rows in canonical UUID order. Product/category/variant locks protect purchase eligibility; stock increments use the database predicate `on_hand - reserved >= quantity`. All cart lines and their audit event commit or roll back together. Exact cart retries return the persisted reservation rows, including terminal rows; changed carts and terminal attempts cannot reopen inventory.

The caller-owned transaction methods are the integration seam for checkout and payment work:

- COD-395 should start a Drizzle transaction, call `lockCheckoutAttemptForUpdate(tx, checkoutAttemptId)` before writing checkout-related rows, create its order, then call `reserveInTransaction(tx, checkoutAttemptId, lines, orderId)`. This keeps order creation, reservation rows, stock counters and audit history atomic.
- COD-396 must use the same checkout-attempt mutex before adding or changing payment attempts. After it persists verified payment outcomes in that transaction, it can call `consumeInTransaction(tx, paymentAttemptId)` or one of the `releaseAfter*InTransaction` methods. The standalone wrappers start and own a bounded transaction; transaction-composable methods do not retry or commit the caller's transaction.
- Consumption requires a persisted `payment_attempts.status = 'succeeded'`, non-null `confirmed_at`, a matching linked order/checkout, and the exact order amount in NGN. `order_status = 'paid'`, a redirect, or browser-supplied state is not payment evidence.
- Provider-failure and cancellation release require the complete payment-attempt ID set plus trusted internal closure evidence and terminal `failed`/`cancelled` states. Expiry additionally requires the stored `checkout_attempts.expires_at` to be due according to PostgreSQL `clock_timestamp()` and persists `provider_expiry_confirmed_at` with the release. A timestamp/status alone is insufficient. If reconciliation finds a new or ambiguous payment attempt, it must re-check provider state while holding the checkout mutex; do not call a provider over the network while holding database locks. COD-396 must not add or reopen attempts after expiry/release has been confirmed.
- If a provider later reports success after a reservation was released, COD-396 must not call consume as a way to reacquire inventory: consume rejects released reservations and never decrements physical stock without an active hold. COD-396 must keep the order/payment in its reconciliation or `on_hold` path and use an explicitly safe stock reallocation flow if the business later approves one; this service does not silently reserve again.
- A checkout failure may release before provider initiation only when checkout state proves failure and no payment attempt was initiated. `on_hold`, successful, pending, underpaid, disputed, or otherwise ambiguous attempts retain stock for manual reconciliation.

Each state transition writes one minimal `audit_events` row inside the same transaction. It contains reservation/payment/order identifiers, transition and reason only; never provider payloads, credentials or customer data. PostgreSQL serialization failures, deadlocks and lock-not-available errors are retried only around the complete standalone transaction; callers of the transaction-composable methods own their retry boundary and must replay the same checkout/cart idempotently.

## Guest checkout and order access (COD-395)

- `POST /v1/checkouts/preview` uses one current PostgreSQL read to price each distinct variant in integer kobo and check its requested quantity. Preview takes no locks and creates no reservations; order creation repeats the checks.
- `POST /v1/checkouts` rejects client prices/totals, validates guest details and policy acceptance, then performs claim, policy lock, catalogue price/snapshot reads, order and item writes, stock reservation, initial payment lifecycle row, one-time token hash, and audit events in one `READ COMMITTED` transaction. Lock order is checkout attempt, active policy pointer, products, categories, variants, then stock rows sorted by UUID. COD-390 owns stock balance changes. No provider call occurs here; orders and payment attempts remain `pending_payment` / `created` until COD-396 adds verified provider initiation and reconciliation.
- The idempotency key has a transaction-scoped advisory mutex plus the database unique constraint. A request racing an uncommitted attempt receives `409 CHECKOUT_ALREADY_IN_PROGRESS`; a committed order replays only `{ orderReference, recovery: { method: "support" } }`. The existing schema stores no request fingerprint, so a valid changed body with that same key cannot be distinguished and receives the same safe replay. No migration was added for fingerprinting.
- The initial guest bearer token is 256 random bits. Only its SHA-256 hash and the database-enforced absolute 90-day UTC expiry are persisted. The initial response returns it once; the read-only `GET /v1/guest/orders/:orderReference` checks the hash, expiry and revocation in the same SQL statement as its safe receipt projection. Private success and error responses use `no-store` and `no-referrer`.
- `CommerceService` has internal recovery, revocation and contact/delivery correction methods. They have no HTTP routes. The `DENY_ORDER_OPERATOR_AUTHORIZER` seam denies by default until COD-385 connects verified owner/support authorization; recovery requires trusted actor and verification IDs. Audit rows record token row IDs or changed field names and reason codes, never plaintext tokens or customer field values. COD-400 can call the correction interface after COD-385 authorization is wired.
- COD-396 owns provider initiation and reconciliation. COD-395 does not mark orders paid, consume stock, provide payment retry/cancellation, or collect delivery payment. COD-400 owns the admin order interface and must not expose internal methods before the authorization seam is wired.

## HTTP conventions

- DTOs use `class-validator` constraints and `class-transformer` for nested DTOs. Global validation rejects unknown properties and unsafe implicit type conversion. Add explicit nested validation metadata (`@ValidateNested` and `@Type`) for nested objects.
- Errors use RFC 9457 Problem Details (`application/problem+json`) with stable `code` and `correlationId` fields. Validation failures use `VALIDATION_FAILED` and sanitized `fieldErrors`. Unhandled errors use `INTERNAL_ERROR` and never return exception messages or stack traces.
- The API returns the `X-Correlation-ID` response header. A valid UUID supplied in `X-Correlation-ID` is reused; other values are replaced with a generated UUID.
- Request logs are one JSON object per line and include method, matched route template, status, duration and correlation ID. Unmatched paths are logged as `<unmatched>`. Query strings, bodies, headers, cookies, bearer tokens, and arbitrary unmatched paths are never logged.
- `GET /health` is liveness and preserves `{ "status": "ok", "service": "api" }`. `GET /ready` checks PostgreSQL with a 1 second bound, returning `{ "status": "ok", "service": "api" }` or HTTP 503 with `{ "status": "unavailable", "service": "api" }`. It exposes no connection details. Local development can run without `DATABASE_URL`; production requires it.

## Configuration

`PORT` defaults to `4000` and must be an integer from 1 through 65535. `DATABASE_URL` is optional in local development and required in production; when supplied it must be a PostgreSQL URL. Configuration errors name the key without printing its value. Provider credentials remain optional until their feature is implemented.

Future controllers should define DTO classes, use nested validation explicitly, throw Nest HTTP exceptions for expected failures, and let the global filter serialize them. Do not log request bodies, authorization/cookie headers, personal data, provider secrets, or database URLs.
