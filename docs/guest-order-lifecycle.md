# Guest order lifecycle implementation

This document records backend transaction and security boundaries for COD-395 and COD-396. The wire format remains defined by the [public commerce API contract](public-commerce-api.md) and [OpenAPI specification](public-commerce.openapi.json); this file does not redefine their request or response fields.

## Checkout transaction

`POST /v1/checkouts/preview` reads current variant prices and requested-quantity availability in one PostgreSQL statement. It does not reserve stock. A preview may become stale before checkout.

`POST /v1/checkouts` uses one `READ COMMITTED` transaction for the checkout attempt, policy snapshot, authoritative catalogue reads, order, item snapshots, stock availability validation without reservation, initial payment state, guest token, transactional order-notification outbox row, and audit events. No provider or other network call runs inside the transaction. The lock order is:

1. Transaction advisory lock keyed by a domain-separated hash of the idempotency key.
2. COD-390 checkout-attempt row lock.
3. COD-397 active-policy pointer shared lock, held through commit.
4. Published product rows, active category rows, and active variant rows in UUID order.
5. Variant stock rows in UUID order.

Catalogue locks are held while prices, names, SKUs, sizes and colors are snapshotted. Stock is checked under row locks, but no stock reservation is made during unpaid order creation. Multiple unpaid orders may pass availability for the same unit; payment initiation serializes each order and reserves before provider contact. The order-created notification is enqueued with a stable order-derived idempotency key; SendByte delivery remains asynchronous and is not part of checkout. If any write or audit action fails, PostgreSQL rolls back the order, payment state, tokens, outbox row and idempotency claim together.

All amounts are integer NGN kobo. Line and cart totals use `bigint` and must fit the OpenAPI safe-integer range before they are serialized or stored. Client prices, totals, stock claims, provider data, and payment state are not accepted.

## Idempotency and payment boundary

The transaction-scoped advisory lock returns `409 CHECKOUT_ALREADY_IN_PROGRESS` for an overlapping request that has not committed yet. The unique `checkout_attempts.idempotency_key` remains the durable database guard. Once an order exists, replay returns only the order reference and support recovery marker. The current schema has no canonical request fingerprint, so a valid changed body with a used key receives the same minimal replay; this implementation does not add a fingerprint migration or change that contract.

COD-395 persists the order as `pending_payment` and an initial payment attempt/event as `created`. COD-396 exposes a separately scoped 24-hour payment initiation token and `POST /guest/orders/{orderReference}/payment`. Before provider contact, it locks the checkout attempt and order, revalidates product eligibility, available stock and every current variant price against immutable order-item snapshots, then reserves the order quantities atomically with a durable request identity. Provider calls occur after commit, using the same provider idempotency key on retries. An ambiguous result keeps the reservation and intent pending until provider inquiry establishes the outcome; it never blindly creates a second session. Signed webhooks are durable, deduplicated hints. Reconciliation verifies the checkout and charge against the order reference, exact NGN base amount, charge identity and fee attribution before marking paid and consuming stock. Mismatches and late or unreserved successes remain on hold for review. Reservations are released only after provider-confirmed terminal checkout and conclusive no-funds status. Delivery quotes and delivery payment remain outside website payment collection.

Before the order transaction, the API enforces a shared PostgreSQL fixed-window limit of 10 checkout requests per client IP per UTC minute. It hashes the source address before storage, prunes old counters, and returns `429 RATE_LIMITED` with `Retry-After` when exceeded. It uses `CF-Connecting-IP` on the protected Cloudflare path and the socket address for direct/local requests; do not trust arbitrary `X-Forwarded-For` values.

The client-provided API hostname is not selected in this repository, so its Cloudflare zone rule is a deployment prerequisite rather than a change in this PR. Before public launch, configure a matching or stricter Cloudflare WAF rule for `POST /v1/checkouts`, with a custom `429` JSON response, and restrict origin access to Cloudflare/Caddy. Cloudflare's rate-limit custom response supports the status, content type, and body; add a response-header rule for `Retry-After` if the client contract requires that header on edge-generated responses. See [Cloudflare rate limiting parameters](https://developers.cloudflare.com/waf/rate-limiting-rules/parameters/). This edge rule complements the API-side counter and rejects excess requests before they reach PostgreSQL.

## Guest access and recovery

The initial bearer credential contains 256 bits of random data. Only its SHA-256 hash is stored. PostgreSQL sets an absolute UTC expiry exactly 90 × 24 hours after the recorded issuance time; reads require `expires_at > statement_timestamp()` and check expiry, revocation, order reference, and the read-only receipt projection in one statement. Guest access does not reveal contact/address data and does not authorize updates, cancellations, payments, or administrative operations.

Checkout creation returns the plaintext token once. Same-key replay never returns it. API errors and successful private responses use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`; request logs include only the matched route template, status, duration and correlation ID.

The storefront keeps each receipt credential in a separate host-only, `HttpOnly`, `SameSite=Lax` cookie named by its non-secret order reference and scoped to `/api/receipt/{orderReference}`. The cookie is sent only to that order's same-origin receipt proxy; `Secure` is enabled in production. New receipt cookies are issued from a server timestamp captured before checkout creation and expire no later than 90 days after that point. A checkout session predating this mechanism can live for at most 24 hours, so a missing receipt cookie is restored with a conservative 89-day lifetime. Payment checks do not extend an existing receipt cookie. The backend remains authoritative for absolute expiry and revocation. A successful payment check re-establishes the matching cookie from its validated checkout session before returning a token-free receipt path. Receipt reads return only the private order projection, use `no-store`, and accept separately issued fragment bearers for compatibility; fragments are removed from the address bar and sent only in the `Authorization` header. The storefront does not include receipt tokens in browser JavaScript responses, Server Action results, analytics, or application-owned logs.

`CommerceService` exposes internal revoke, rotate and correction operations, but no HTTP route. `DENY_ORDER_OPERATOR_AUTHORIZER` denies by default. COD-385 must replace that seam with a verified owner/support principal and opaque verification reference before a command or admin route can invoke these methods. Recovery locks the order before token rows, revokes any previous unrevoked token, issues a fresh 90-day token, and writes a minimal audit record atomically. The new plaintext token is returned only to the trusted internal caller after commit.

Contact and delivery corrections use an explicit field allowlist, lock the order row, and audit the actor, changed field names, reason code, and verification reference. Audit details omit customer values. Corrections cannot modify prices, item snapshots, payment records, order totals, or accepted-policy snapshots. COD-400 owns the administrative order interface and must use COD-385 authorization before exposing correction or recovery controls.

## Verification

The API integration suite applies Drizzle migrations twice to an isolated local PostgreSQL database named `auray_test`. It checks rate-limit counters, notification outbox atomicity, reservation concurrency, duplicate checkout keys, competing unpaid last-stock orders, payment initiation and webhook idempotency, provider reconciliation, stock consumption/release, both checkout/policy publication commit orders, catalogue price update serialization, rollback after token insertion, token expiry/rotation/revocation, private projections, and authorized recovery/corrections. Never point this suite at production or shared development data.
