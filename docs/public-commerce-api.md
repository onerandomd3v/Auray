# Public commerce API contract

This document and [OpenAPI 3.1](public-commerce.openapi.json) define the public storefront contract implemented by the NestJS API. The contract test checks the OpenAPI examples against the sanitized [fixtures](fixtures/public-commerce.json). Passing contract or unit tests does not establish provider-account behavior or production deployment readiness.

## Conventions

- Base path: `/v1`; JSON UTF-8. Success payloads use `{ "data": ... }`; paginated list responses also include `{ "meta": { "nextCursor": ... } }`.
- Every response includes `X-Correlation-ID`. Clients may send a UUID in that header; otherwise the server assigns one. Echo the value in support diagnostics, but never include secrets or personal data in it.
- Errors use RFC 9457 Problem Details (`application/problem+json`) with stable `code`, `correlationId`, and optional safe `fieldErrors` extensions. Do not return stack traces, SQL, provider payloads, tokens, or internal IDs.
- OpenAPI declares the read-only guest bearer scheme as the default and explicitly marks catalogue, policy, and checkout operations anonymous. Only `GET /guest/orders/{orderReference}` requires `GuestOrderToken`.
- Catalogue list endpoints use opaque cursor pagination: `limit` (default 24, max 100) and `cursor`. Responses include `nextCursor` (null at end). Cursors are opaque and must not be synthesized by clients.
- Product listing supports `sort=relevance|newest|price_asc|price_desc|name_asc`; default is `relevance` when `q` is present and `newest` otherwise. `relevance` ranks exact normalized-name matches before prefixes and substrings, then uses newest publication and slug ascending. `newest` sorts by publication time descending; `price_asc`/`price_desc` use the lowest listed price among active variants; `name_asc` compares names case-insensitively. Each sort uses slug ascending as its final tie-break. Category pages are ordered by `sortOrder` ascending, then slug ascending. Cursor traversal uses the same order; clients must not infer total counts.
- Public catalogue and current policy are read-only. Only published/active records are returned. Product prices and availability are advisory until checkout; the server rechecks both.
- Amounts are integer NGN kobo (`amountKobo`); never use floating-point money. Product order totals exclude delivery.
- `POST /checkouts` requires `Idempotency-Key` (1–160 visible ASCII characters). A previously seen key never starts another checkout. If an order exists, replay returns only its order reference and support recovery guidance; if creation is still in progress, return `409 CHECKOUT_ALREADY_IN_PROGRESS`. Current persistence has no request fingerprint, so the server cannot promise to distinguish a changed body under a reused key. Never replay the token, private URL, customer data, items, or payment redirect. A future differentiated idempotency conflict requires a stored canonical request fingerprint.
- Order references identify an order but do not authorize access. The one-time `guestAccessToken` is a read-only opaque bearer secret. The one-time `paymentInitiationToken` is a separate opaque bearer with a 24-hour lifetime; it can only initiate or resume that order's single existing Bachs payment attempt. The `201` JSON body returns both tokens once; checkout replay returns neither. Never put either token in logs, analytics, referrers, URL paths or query strings. Send `guestAccessToken` only to `GET /guest/orders/{orderReference}` and `paymentInitiationToken` only to `POST /guest/orders/{orderReference}/payment`. Both endpoints and their errors use `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
- The guest token is read-only, expires 90 days after issuance, and can be revoked/reissued only through a separately authorized recovery flow. No customer account, OTP, or public token-renewal endpoint is defined here. Do not infer token recovery from an order reference or email address alone.

## Resources and checkout

`GET /catalog/categories`, `GET /catalog/products`, and `GET /catalog/products/{slug}` expose published category/product data, images, active size/color variants, integer-kobo price and per-variant `availability` (`in_stock` or `out_of_stock`). Exact stock counts are not exposed. Product filters use `category` slug and `q` text; `size`, `color`, and `inStock` are evaluated against the same active variant. Pagination is cursor-based.

`GET /policies/current` returns only the active published immutable policy, including its `versionId`, `version`, and exact `content`. Checkout must submit that policy UUID as `acceptedPolicyVersionId` and explicit affirmative acceptance as `policyAccepted: true`; the server binds the current version and timestamp to the order. If the active version changes before order creation, return `409 POLICY_VERSION_STALE` with the current policy version (not the full customer/order object); the client reloads and obtains fresh affirmative acceptance.

`POST /checkouts/preview` accepts variant IDs and positive quantities and returns server-calculated current prices, totals and requested-quantity availability without reserving stock. A `200` preview contains only lines currently available in the requested quantity. The preview is advisory only; stock can change before checkout. If a requested quantity is unavailable, return `409 AVAILABILITY_CHANGED` with the affected variant ID, without exposing remaining inventory.

`POST /checkouts` accepts variant IDs and positive quantities plus guest name, email, phone, delivery address, and current-policy acceptance. Client prices, totals, stock claims, payment status, provider, currency, payment method, and redirect URLs are forbidden. It creates an unpaid order and one `created` Bachs payment attempt, returning separate one-time guest and payment tokens. Same-key replay returns only `{ orderReference, recovery: { method: "support" } }`.

`POST /guest/orders/{orderReference}/payment` requires `Authorization: Bearer <paymentInitiationToken>` and an empty request body. It revalidates the order's snapshotted prices, current published/active products, variants and stock, then atomically reserves stock and records one stable Bachs request identity before making the provider call. It sends the product total in NGN only; delivery is excluded. `AURAY_STOREFRONT_ORIGIN` must be a fixed HTTPS origin for success/cancel returns. If Bachs returns a checkout, the response includes the hosted URL and expiry. Repeated calls return the existing URL; an ambiguous request stays pending and is never blindly reposted. A payment token cannot read an order, create another attempt or replace the read-only guest token.

The deployed Bachs webhook URL is `POST /v1/webhooks/bachs`. It verifies `X-Bachs-Signature-V2` against Nest's captured raw request bytes and durably records the event ID before acknowledging it. Duplicate delivery is idempotent. Webhook payloads are reconciliation hints; the API confirms success from Bachs checkout and payment inquiries, checking the order reference, base amount, NGN currency, charge identity and documented processing-fee attribution before consuming reserved stock. Browser returns and webhook success alone do not mark an order paid.

If Bachs payment initiation is unavailable, the result must not claim success or expose an unverified provider method. The backend owns retry eligibility and must confirm prior checkout closure/reconcile stock before any new attempt. The public contract does not provide an operation to create a new payment attempt for the same order. The existing payment-initiation token can resume only its same persisted attempt; a new checkout requires a deliberate new submission and server-side reconciliation of any prior attempt.

`GET /guest/orders/{orderReference}` requires `Authorization: Bearer <guestAccessToken>` and returns a private, read-only projection suitable for receipt/status polling. It exposes only safe item snapshots, product total, payment outcome, fulfilment status, and manual delivery-payment status. It does not expose customer contact/address, provider references, webhook/refund internals, or other orders. Unknown, expired, revoked, or mismatched credentials return the same `404 GUEST_ORDER_NOT_FOUND` response to reduce order enumeration. Do not cache this response.

## Independent status fields

- `orderStatus`: `pending_payment | paid | on_hold | cancelled | completed` (order lifecycle; `completed` is not a substitute for fulfilment).
- `productPayment.status`: `created | pending | succeeded | failed | cancelled | disputed | underpaid | on_hold`. Only an authoritative verified Bachs confirmation with matching reference, exact provider-side amount and currency can produce `succeeded`; browser return never does. The API may normalize provider-specific outcomes, but does not expose provider metadata.
- `fulfilmentStatus`: `unfulfilled | processing | dispatched | delivered | returned`.
- `deliveryPayment`: nullable; when present, `status` is `unpaid | paid | waived | refunded`. This is manually recorded by staff for offline delivery payment. It reflects only the current quoted/accepted quote's events; older quote records do not carry forward. An unlinked event is exposed only before any quote history exists. No public route collects or initiates it.

These fields are intentionally independent. A delivery quote or delivery-payment status never changes product payment, and product payment does not imply dispatch/delivery.

## Errors and client handling

Malformed requests use `400`; semantic field validation uses `422 VALIDATION_FAILED`. Use `404` for missing public resources or invalid scoped tokens; `409` for stale policy, changed cart inventory, reused idempotency key still in progress, or checkout state conflicts; `429 RATE_LIMITED` with `Retry-After`; and `503 SERVICE_UNAVAILABLE` for transient dependency failures. Do not represent a failed payment initiation as a paid order. Repeat an ambiguous initiation with the same payment token to read the existing attempt; do not make a new provider request unless reconciliation establishes that is safe.

## Contract fixtures

The sanitized JSON fixtures provide synthetic examples for loading, empty, error, out-of-stock, stale-policy, checkout pending, payment failed, and confirmed-paid views. They mirror named OpenAPI examples; the contract test keeps both representations synchronized. Test suites may use isolated synthetic fixtures and injected API implementations, but the Storefront runtime always calls NestJS. Keep fixture data synthetic. Frontend behavior must depend on documented response fields only; it must not use order references as credentials, calculate authoritative totals, or set state from provider return query parameters. A payment return triggers a GET of the private order resource and renders its server-provided state.

## Not specified here

Admin APIs, webhook callbacks, refunds, delivery quote mutation, email behavior, authentication recovery, rate-limit numeric policy, and provider-specific checkout parameters are outside the public storefront contract. Do not add them to public responses.
