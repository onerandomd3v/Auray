# Guest customer identity and historical migration design

**Status: Proposed for review under COD-474.** This document describes a guest-only internal customer directory for Auray. It does not authorize schema, API, or UI implementation. It recommends preserving the contact values currently stored on each order, treating every guest contact submission as unverified, and linking orders to a shared customer only after an owner-reviewed identity decision. A current internal correction path can overwrite order contact fields, so the original checkout value is not guaranteed to remain available for every historical order. The customer feature must not add further silent rewrites or expose one person's purchase history to someone who merely knows a submitted email address or phone number.

Parent: COD-468 — Customer Management & Order Operations

Source revision reviewed: `origin/main` at `7f8ef3f0db4750ebf7ae4413908c4a0eff1d22db` (2026-12-14)

Scope: COD-474 architecture investigation and design only. No schema or application changes are included.

## Decision summary

- Add an internal customer profile keyed by a stable random UUID and an optional `orders.customer_id` relationship. Keep order contact values independent from the profile's current contact details; customer operations must not rewrite those values. Review the existing correction behavior before promising immutable original checkout values.
- Do not use raw or normalized email, phone, WhatsApp, or name as a unique customer key. They are mutable, shareable, unverified guest input.
- Automatically create a provisional one-order profile for a new guest order. A repeat checkout with matching details may be suggested to the owner as a candidate, but is not attached to a past profile automatically.
- Allow an authenticated owner to confirm or reject candidate links after independent verification through an approved support procedure. Record each decision in the audit log. Never disclose historical purchases during the verification step.
- Backfill existing orders into separate provisional profiles, without changing historical snapshots or silently grouping contacts. Make the backfill idempotent and resumable.
- Derive dates, order counts, paid-order counts and spend from linked orders, payment attempts and successful refund records. Do not maintain mutable summary counters or duplicate payment data.
- Customer directory, profile, history, candidate-match and identity-resolution routes are owner-only through the existing Admin BFF and NestJS authorization boundary. Public guest routes continue to return only the specifically token-authorized single order.

## Current implementation

### Persistence and checkout

PostgreSQL tables are declared in [`apps/api/src/database/schema.ts`](../apps/api/src/database/schema.ts): `orders` at lines 233-260 stores required `customer_name`, `customer_email`, `customer_phone`, delivery address, order totals, policy acceptance, status and timestamps directly on each order. There is no customer table or order-to-customer foreign key. `order_items` at lines 262-289 stores immutable product, variant, SKU, size, colour and price snapshots.

`CheckoutController` validates guest name, email, phone and delivery address at [`apps/api/src/commerce/checkout.controller.ts`](../apps/api/src/commerce/checkout.controller.ts#L50-L82). `CommerceService.checkout` at [`apps/api/src/commerce/commerce.service.ts`](../apps/api/src/commerce/commerce.service.ts#L179-L295) validates input and, in a database transaction, claims the idempotency key, checks policy acceptance, locks catalogue/stock, creates the order and item snapshots, payment attempt, private guest token, and audit events. The checkout key is guarded by an advisory transaction lock and database uniqueness. The API checks input shape, not control of an email address or phone number; no customer identity proof is collected.

Guest contact correction exists internally in `CommerceService` (lines 380-414) and changes current order contact/address fields with an audit event. That event records changed field names, reason code and verification ID, not previous/new contact values. It must not be repurposed to edit a future customer profile. Before customer linking ships, the product owner should decide whether a new immutable contact-snapshot table is needed to retain both original and corrected values. At minimum, the customer feature must leave the currently persisted `orders` contact fields untouched and preserve the existing correction audit trail.

No WhatsApp field is present in the checked-in checkout DTO, `GuestDetailsInput`, `orders` schema, or current Admin order projection. A separate Codex session is implementing WhatsApp numbers and order notes; those fields are planned, not part of the reviewed main revision. Treat WhatsApp as an optional contact method and notes as separate operational data. Customer persistence and backfill must accept legacy orders without WhatsApp. Notes should not be used as identity evidence and should not be copied into a customer profile.

### Order, payment, refund and delivery state

`orders.order_status` permits `pending_payment`, `paid`, `on_hold`, `cancelled`, and `completed` (schema lines 252-258). Fulfilment is independently tracked. `payment_attempts` at schema lines 376-432 use `created`, `pending`, `succeeded`, `failed`, `cancelled`, `disputed`, `underpaid`, and `on_hold`; success has provider-evidence constraints. `payment_events` records transitions (lines 480-498). `refund_requests`, `refund_attempts`, and `refund_events` at lines 500-595 preserve refund request state, attempts and event history, including pending/ambiguous and confirmed success. Delivery quotes and delivery-payment observations are separate tables (lines 310-349); delivery is collected outside the website and is not product revenue.

The owner order projection at [`apps/api/src/commerce/admin-orders.service.ts`](../apps/api/src/commerce/admin-orders.service.ts#L10-L99) derives an order-level product-payment status from attempts and confirmed refunds. Successful refunds distinguish partially and fully refunded; pending/ambiguous refunds are shown separately. This is the right source for status, while spend must calculate integer-kobo captured principal minus confirmed reversals rather than summing the order total or a provider fee.

### Admin authorization and guest privacy

Admin order endpoints are in [`apps/api/src/commerce/admin-orders.controller.ts`](../apps/api/src/commerce/admin-orders.controller.ts#L9-L35). They apply `AdminBffGuard`, then authenticate a live owner session for reads and stronger authorization for mutations. The global Admin namespace guard and BFF policy are described in [`docs/admin-authentication.md`](admin-authentication.md). The Admin application is a server-side BFF; its routes and session handling are in `apps/web/admin/src/server/`.

The public guest-order route is `GET /v1/guest/orders/:orderReference` in [`apps/api/src/commerce/checkout.controller.ts`](../apps/api/src/commerce/checkout.controller.ts#L138-L149). It requires a bearer token, not an order reference alone. `CommerceService.guestOrder` hashes and checks the token and returns only that order. The storefront receipt proxy sets `no-store`, `no-referrer`, and `Vary` in [`apps/web/storefront/src/app/api/receipt/[reference]/route.ts`](../apps/web/storefront/src/app/api/receipt/%5Breference%5D/route.ts#L5-L21). These boundaries must remain intact: no customer search, profile, aggregate history, or identity-match endpoint belongs under a public route.

### Migration conventions

The source schema is Drizzle TypeScript, with checked-in forward SQL migrations under `apps/api/drizzle/` and a Drizzle journal. Existing migrations use named constraints, explicit indexes and `--> statement-breakpoint` boundaries (for example [`apps/api/drizzle/0026_product_media_orphan_fences.sql`](../apps/api/drizzle/0026_product_media_orphan_fences.sql)). `db:migrate` applies reviewed migrations explicitly; production migration sequencing, backup verification, forward-fix and restore constraints are documented in [`docs/development.md`](development.md) and [`docs/operations.md`](operations.md). Migrations are not applied automatically at API startup. The customer backfill should be an operationally observable resumable job or bounded command, not a long migration transaction.

## Proposed customer data model

The logical relationship is one profile to zero or more orders; an order is linked to at most one profile. Keep the relationship nullable during deployment and for records whose identity remains unresolved. Restrict deletion of profiles referenced by orders; use an owner-controlled archival or erasure procedure consistent with legal retention requirements rather than cascading deletion of orders or financial records.

| Entity | Proposed persisted fields | Purpose |
| --- | --- | --- |
| `customers` | `id UUID` primary key; `display_name` nullable; `email` nullable; `phone` nullable; `whatsapp_number` nullable; `identity_status` (`provisional`, `owner_confirmed`, optionally `needs_review`); nullable `source_order_id UUID` with a unique constraint for backfill/initial-profile idempotency; `created_at`, `updated_at`; optional `archived_at` | Stable internal profile and current contact view. Name/contact fields may be absent or corrected. Profile values are not historical order evidence. `source_order_id` records seed provenance only and is not a customer key; avoid an FK that would add a circular dependency with `orders.customer_id`. A profile may begin from one order and later gain orders after reviewed linking. |
| `orders` extension | nullable `customer_id UUID` FK to `customers.id` with `ON DELETE RESTRICT` | Associates an order with a profile without changing its contact snapshot. Index by `(customer_id, created_at, id)`. Existing rows remain valid while null. |
| `customer_identity_events` (recommended) | UUID, customer ID, optional order ID, actor admin ID, action (`created_from_order`, `link_confirmed`, `link_rejected`, `profile_contact_updated`, `profile_archived`), reason code, timestamp; narrowly scoped JSON metadata only if needed | Audits profile edits and identity decisions. Do not store copied contact values in audit JSON. Reuse the existing `audit_events` system only if it can reliably record before/after-safe action metadata and identity-link events with the same access and retention controls. |

`first_order_at`, `most_recent_order_at`, order counts, returning status and spend are **derived**, not stored customer columns. `display_name` and current profile contacts are editable operational values; order snapshot fields are the historical facts. Normalize contact strings for comparison (trim; email case-fold for matching; phone canonicalization only when a country-aware parser can produce an unambiguous E.164 form). Store the user-entered display/contact value as provided or conservatively trimmed; do not destructively rewrite order snapshots. If normalized values are persisted for query speed, mark them as derived search keys, recompute on edits, and use non-unique indexes only. Never make a normalized contact column unique.

WhatsApp should be optional and independently labeled from phone. It may equal the phone number, differ from it, or be absent. Store no delivery address or notes in `customers`: those belong to each order and are unnecessary for a directory summary. A customer profile with no linked order should not be counted as a customer; do not create marketing leads from checkout.

### Entity relationships

```text
customers (1) ──────── (0..N) orders (1) ──────── (1..N) order_items
                               │
                               ├── (0..N) payment_attempts ── (0..N) refund_requests
                               ├── (0..N) delivery_quotes / delivery_payment_events
                               └── guest_order_tokens (private access to this order only)
```

The profile relationship does not grant guest access. Customer history is an owner-side aggregation, not a credential or a public capability.

## Identity matching policy

No submitted contact value, including an exact match, proves that the submitter is the person who placed a prior order. Email aliases, family/business/shared phone numbers, recycled numbers, typos, deliberate impersonation and malicious attempts to enumerate past purchases are expected cases. Matching should therefore be split into **candidate generation** and **identity resolution**.

1. For every checkout, normalize only for candidate search. Create a new provisional customer from the submitted values and associate the new order to it in the checkout transaction. Preserve the order snapshot independently.
2. Candidate generation may return possible existing profiles to the owner when exact normalized email and phone both match, with a compatible name signal. Exact phone-only, email-only, name-only, WhatsApp-only, fuzzy or conflicting matches must not auto-link. Candidate results are internal, rate-limited, paginated/limited and must not reveal any purchase detail to the guest.
3. The owner reviews a candidate and independently confirms the person through an approved support procedure that does not disclose prior order details. On confirmation, the owner may link the new order/profile history and choose current profile contacts. Record actor, time and reason. Until then, profiles remain separate and their purchases are not shown together.
4. Conflicts, shared contacts, changed contact details, suspected typo, or multiple possible candidates remain separate and flagged for manual review. Do not fuzzy-merge. Provide a reversible correction path that moves order links under an audited owner action while keeping order snapshots unchanged.

No email/phone OTP, customer account, password, public identity lookup, or customer history endpoint is proposed. If a future product decision introduces a contact-verification procedure, its threat model and customer communications need separate review; verified contact can strengthen a candidate signal but still does not necessarily prove a unique person where contacts are shared.

| Match evidence at checkout or backfill | Automatic link? | Handling |
| --- | --- | --- |
| Exact normalized email and phone, same normalized name, one candidate | No | Suggest candidate to owner; contact details are still unverified. |
| Exact email only or exact phone only | No | Keep separate; optionally show a low-confidence owner-only suggestion. Shared/recycled contact risk is high. |
| Email and phone point to different profiles | No | Mark conflict for owner review; do not choose a winner. |
| WhatsApp matches phone or a profile | No | Candidate signal only; optional field and not proof of identity. |
| Same name, fuzzy spelling, changed email/phone, or phone not safely canonicalizable | No | Keep separate; manual review only with external evidence. |
| Multiple candidates or shared family/business contact | No | Leave separate and unresolved. Never merge a cluster automatically. |
| Owner confirms after independent support verification | Owner action only | Link under audit; do not reveal purchase history during verification. |
| No usable contact value or incomplete historical data | No | Preserve available snapshot values and leave unresolved/one-order provisional. |

Concurrency and duplicate records: simultaneous checkouts must each commit independently under their own checkout idempotency key. Do not use a check-then-insert contact lookup as a uniqueness mechanism. Database uniqueness should cover stable IDs and the migration source order only, not contact strings. If two checkouts race or a retry replays an idempotency key, each order remains associated once; a later owner review can resolve duplicates. Rate limits should be applied to checkout as today and separately to owner search/identity actions. Validate and length-limit inputs, bind SQL parameters, escape search, avoid returning candidate matches to public callers, and audit administrative linking to reduce enumeration and malicious false association.

## Historical migration and backfill

### Invariants

- Do not delete or change any existing order field or related item, payment/refund event, delivery event, token, or audit record as part of customer linking. The only backfill update to an existing order is populating the newly added `customer_id` column.
- Do not infer missing values. Profile contact fields may be null. No WhatsApp is required for legacy orders.
- Initially create one provisional profile per historical order and associate that single order. This deliberately undercounts returning customers until an owner confirms identity; it prevents a guessed merge from joining two people's histories.
- Never group profiles by email/phone/name automatically during backfill. Candidate reports can be generated afterward from normalized values, but remain suggestions.
- Use stable per-order idempotency so rerunning or resuming a batch cannot create duplicate profiles or duplicate links.

### Deployment sequence

1. **Preflight:** take and verify a backup; record total orders and null/invalid contact counts; measure table size and a representative batch duration; prepare a dry-run report. Use synthetic data in test/CI and never copy production customer data into Git or tickets.
2. **Expand schema:** add `customers`, optional `orders.customer_id`, an optional unique `customers.source_order_id` used only for the initial per-order seed, and non-unique lookup/history indexes. Add the FK as `NOT VALID` then validate separately if the PostgreSQL version and chosen migration mechanics support it. Do not set a default that rewrites the entire orders table. Make the first migration safe with existing API code still running.
3. **Deploy compatible API:** reads tolerate null `customer_id`; checkout can create/link a provisional profile transactionally. During the rolling deployment window, old API instances may still create unlinked orders. Do not turn on the owner directory as complete while unlinked orders remain.
4. **Backfill in bounded transactions:** scan by stable order UUID/keyset, `WHERE customer_id IS NULL`, ordered by `id`; claim a bounded batch with `FOR UPDATE SKIP LOCKED` or an equivalent single-worker lease. For each order, insert a provisional customer copied only from that order's currently persisted contact fields, with `source_order_id=order.id`; then link it with a conditional `UPDATE ... WHERE customer_id IS NULL`. A unique `source_order_id` plus transaction makes retries idempotent. For checkout, create the order first, then insert the profile with its new order ID as provenance and set `customer_id`, all inside the existing transaction. Commit each small batch (initial cap e.g. 250, tune by measured locks/latency), checkpoint last key and counts, and allow pause/resume. Use brief transactions; do not hold one transaction over the entire data set.
5. **Catch up and verify:** continue batches until no null-linked orders remain, then run a second sweep after all old app instances have drained. Reconcile counts and spot-check oldest/newest orders. Confirm all created profiles have exactly their seed order before owner decisions, and confirm snapshots are byte/value unchanged from the preflight baseline.
6. **Enable directory:** only after backfill verification, enable owner list/history reads. Keep feature flag or route disabled while partial. Future orders are linked at creation; if deployment order makes that impossible, the backfill catch-up handles the gap.
7. **Review candidates gradually:** present exact-match candidates to owner after initial rollout. Owner resolution should be a separate audited transaction that locks affected customer/order rows, checks current ownership, and refuses contradictory links. Do not run unattended identity merges.

Transactions should be small, retry serialization/deadlock/connection interruptions with bounded backoff, and rely on stable uniqueness rather than fragile job memory. Add operational metrics for scanned, linked, skipped/already-linked, invalid/missing-contact and failed counts without logging PII. The command must be safe to stop at any point. A dry-run mode reports planned counts without writes. Never run this job automatically on API startup.

### Verification and recovery

Before and after backfill compare total order count and per-status counts; `customer_id IS NULL` count; linked-order count; profile count; duplicate seed-source count; order/contact/item/payment/refund aggregate checksums or deterministic row counts; and a sample of first/last IDs. Ensure each seeded customer has its unique source order and no unintended multi-order profiles. Validate FK and indexes, run customer query plans, and reconcile total product payment/refund sums before enabling metrics.

If a batch fails, roll back that batch and resume from the stable scan; uniqueness and conditional link updates make replays safe. If verification finds incorrect links, disable customer history reads and repair only the relationship/profile layer with an audited forward correction. Never roll back by deleting or modifying existing contact/order/payment facts, and never drop the new table as a shortcut. Restore from verified backup only under the existing incident procedure if a broader database integrity problem occurs. All timing and batch size remain operational decisions based on staging measurements.

## Checkout integration

After validation and inside the existing `CommerceService.checkout` transaction, insert the order with its current contact fields, insert a provisional `customers` row from the submitted guest details with `source_order_id` set to the new order ID, then set that order's `customer_id`; keep the existing order and item snapshot columns otherwise unchanged. The new customer insert must be part of the same transaction as the idempotent order creation, so a failed checkout leaves neither an orphan profile nor an unlinked order. On idempotent replay, return the existing result as today and do not create a second profile. If a later approved flow supports an owner-confirmed existing identity, it must not be selected from unverified guest-supplied identifiers at checkout; attach only through the audited owner action after review.

For the planned WhatsApp work, add its optional value to checkout/profile creation only if the separate implementation is approved and merged. Existing orders and migrations continue to allow null. Keep order notes as order-scoped and out of customer identity matching. Do not copy profile contact edits back to historic orders. Any change to correction behavior needs a separate decision on snapshot immutability and existing audit requirements.

## Proposed owner API contracts

These are proposals, not routes in the current API. Put them under `/v1/admin/customers` so the global Admin namespace guard and `AdminBffGuard` apply; add same-origin BFF proxies in `apps/web/admin`. Each route authenticates a live owner session in NestJS. Return `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Use bounded pagination, fixed projections, validated query/body DTOs, parameterized queries, no raw audit/provider payloads and no caching.

| Method and route | Contract |
| --- | --- |
| `GET /v1/admin/customers?page=&pageSize=&q=` | Owner-only directory. Search name/email/phone using bounded input; return stable ID, current display contacts, identity status, first/most recent linked order date, linked order count, successful paid-order count, net product spend and whether unresolved identity candidates exist. Exclude address, order notes, guest tokens, provider secrets and audit JSON. |
| `GET /v1/admin/customers/:customerId` | Owner-only profile and paginated order history. Return profile current contacts and identity status separately from each order's immutable contact snapshot, reference/date, order/payment/fulfilment status, product total and derived net spend. No guest token or raw payment event payload. |
| `GET /v1/admin/customers/:customerId/match-candidates` | Owner-only, bounded candidate list, confidence reason codes (e.g. `email_and_phone_match`) and masked/limited context. It may suggest likely duplicate profiles but does not return history and does not mutate links. Avoid exposing this as a guest-facing lookup or general order search. |
| `PATCH /v1/admin/customers/:customerId` | Owner-only update to current profile name/contact and optional WhatsApp value; strict allowlist, explicit reason code, audit event. Never updates order snapshots. No verified flag may be set by a bare body field. |
| `POST /v1/admin/customers/:customerId/identity-decisions` | Owner-only explicit `confirm_link` or `keep_separate` with target order/profile, reason code and expected version. Validate no contradictory link, lock affected rows in a transaction, preserve snapshots, write audit event, and make repeated request idempotent. Do not expose a merge that deletes historical evidence. |

An alternative is `GET /customers/:id/orders` nested pagination rather than embedding a history field in profile detail; prefer a separate paginated resource if profiles can accumulate large histories. All routes should be absent from the public OpenAPI contract. Only the minimum contact fields necessary for the current owner task should appear in list rows.

## Metric definitions

Metrics use an explicit reporting interval in Auray's configured business timezone (timezone and period UX remain unresolved). Store and compare instants in UTC. Derive customer metrics from **linked** orders and authoritative event tables at query time or through a read-only aggregate query/view; do not update counters on checkout. Historical provisional profiles intentionally remain one order each until owner confirmation. Show a data-quality indicator for unlinked orders and unresolved profiles so counts are not presented as deduplicated people prematurely.

| Metric | Authoritative calculation |
| --- | --- |
| Total customers | Count distinct `customer_id` values having at least one order, regardless of payment state, across retained history. Exclude profiles with no order. Separately expose unresolved/unlinked order count; do not equate provisional profile count with verified people. |
| New customers | In the selected interval, count linked profiles whose earliest linked order `created_at` falls in the interval. All placed orders qualify, including unpaid/cancelled orders, because first contact/order is about order creation, not revenue. |
| Returning customers | For the interval, count linked profiles with at least one order in the interval and at least one earlier order before it. For an all-time returning count, count profiles with two or more distinct linked orders. Unresolved separate profiles can undercount returners. |
| Total orders | Count distinct retained order rows created in the interval, including pending, unpaid, cancelled, on-hold and completed orders. Order status is reported separately. |
| Successfully paid orders | Count distinct orders with at least one authoritative `payment_attempts.status='succeeded'` capture recorded/confirmed in interval. A redirect, created/pending attempt, underpayment, failed/cancelled attempt, on-hold capture, or delivery-payment event is not success. A later refund does not erase the fact that a capture succeeded; expose refunded/disputed breakdown separately. |
| Net product spend | For the interval, sum successfully captured product principal in NGN kobo, less `refund_requests.amount_kobo` only where refund status is succeeded and linked payment attempt is authoritative succeeded. Subtract confirmed chargeback/lost-dispute reversals when a durable authoritative record exists. Pending/ambiguous refunds do not reduce spend until confirmed. Exclude delivery entirely, provider fees, failed/unpaid orders and unresolved/on-hold money. For an open dispute, show amount disputed separately and exclude it from realized/net spend pending resolution; on a won dispute restore it, on a lost dispute keep it excluded. Convert/display NGN only from authoritative order-currency kobo; do not sum provider-side fee or foreign-currency strings. |
| First order date | Minimum `orders.created_at` across linked orders. It is order creation time, even if that order remains unpaid/cancelled. |
| Most recent order date | Maximum `orders.created_at` across linked orders; do not substitute `updated_at`, payment date, fulfilment date or refund date. |

Payment state effects: unpaid/pending, failed, underpaid, cancelled-before-capture and order-cancelled-with-no-capture add zero product spend; an order remains in total orders and can be a new customer event. A confirmed succeeded payment adds captured product principal. A partial successful refund subtracts only its succeeded amount. Full refund reduces net spend to zero while the order remains a successfully paid order historically. Requested, pending or ambiguous refund leaves spend unchanged until settled. `disputed` or `on_hold` payment amounts do not count as realized spend until resolved; never treat a status alone as a confirmed refund. Cancelled orders with a valid successful capture remain paid history and are netted by confirmed refunds or chargeback outcomes. Delivery quotes and off-site delivery-payment observations are excluded from every product-spend calculation.

The existing schema has a single-capture-per-order partial unique index and payment/refund events, but current dispute outcomes may not provide a separate durable chargeback amount/status. Confirm the source of truth for won/lost chargeback accounting before claiming net spend is fully realized. Keep disputed amount as a separately labeled exclusion until that ledger exists; do not invent refund rows for chargebacks.

## Privacy and security

- Keep all customer APIs behind the owner BFF and API owner-session checks. Do not add customer account authentication, public search, public order history, customer profile IDs in public responses, or infer access from order reference/email/phone.
- Treat profile details and match candidates as personal data. Collect no data that is not needed for owner support and order operations. Do not add marketing subscriptions, enrichment, analytics identifiers or customer tracking.
- Keep order contact values independent of customer profile edits. The current correction workflow can overwrite those order fields; decide whether to add a separately retained original-contact snapshot before the customer feature launches. A profile contact change must affect only current profile details. For any future data correction/erasure request, preserve financial/order evidence according to approved retention policy and separate the policy decision from implementation.
- Mark checkout values and migrated profiles as unverified/provisional. Do not represent verified status based on syntax, successful email delivery, possession of an order reference, exact field match or a customer-entered WhatsApp value. Owner confirmation must include a separate, documented verification procedure and minimal reason code.
- Do not reveal candidate existence, names, order counts or past purchases to a guest. Do not send unsolicited email/WhatsApp about another order or market to customers. No order notes or addresses in customer list results.
- Use owner-only audit events for profile contact edits, linking, unlinking and archival. Audit metadata should contain IDs, actor, action, timestamp and a controlled reason code, not full PII, tokens or unnecessary free text. No PII, tokens, or identity search terms in logs.
- Bind and limit all queries; cap page sizes and search lengths; rate-limit sensitive operations; use CSRF/Origin controls for mutations; require re-authentication if the existing policy says a higher-risk action needs it. Include generic not-found responses where exposing profile existence would matter.
- Establish data retention, owner access review, backup access, and response procedures with the business owner before launch. Backups retain personal data and must follow existing encrypted backup and restore controls.

## Alternatives considered

| Alternative | Reason not recommended now |
| --- | --- |
| Use normalized email as a unique customer ID | Emails change, can be shared/aliased/typoed and are unverified. It can merge unrelated people and leaks purchase history if used for access. |
| Use phone or WhatsApp as unique ID | Shared/recycled numbers and formatting/country-code ambiguity make false merges likely; WhatsApp is optional/planned. |
| Require email AND phone to match for automatic linking | Reduces accidental matches but does not prove identity: contacts can be shared, changed together or maliciously submitted. Use only as a candidate-generation rule. |
| Fuzzy name/address/contact matching | High false-positive risk and hard to explain or reverse. Delivery address is order-specific and should not be a customer key. |
| Create accounts, OTP or a public history portal | Explicitly outside the objective; changes the guest-only product and authentication/privacy model. |
| Copy historical contact details into a normalized customer table and rewrite orders | Duplicates mutable data, destroys the distinction between profile and order snapshot, and risks changing historical evidence. |
| Denormalized customer order/spend counters | Adds consistency work across payment/refund transitions and disputes. Derived queries are sufficient initially; consider read models only after measured performance evidence. |
| Fully automated probabilistic identity resolution | A confidence score cannot supply proof and automated merges would join private purchase histories incorrectly. Keep human review and reversible audit. |

## Risks and unresolved decisions

1. **Verification procedure:** the business owner must approve what independent evidence allows an owner to confirm a person's identity without revealing order history first. Until approved, candidate profiles remain separate.
2. **Contact correction and snapshot semantics:** current internal correction updates order contact fields. Decide whether immutable initial snapshots must be added before customer links ship, or whether the existing audit event is sufficient evidence. Do not silently change the existing support workflow.
3. **WhatsApp/order-note implementation:** planned work is not on the reviewed main revision. Rebase this model against the merged contract before implementation; WhatsApp remains optional, notes remain order-scoped.
4. **Chargeback ledger:** confirm whether dispute wins/losses and amount are persisted authoritatively; without that, net spend must label disputed funds as excluded/pending and cannot claim full reconciliation.
5. **Timezone and reporting interval:** select business timezone, default reporting periods, and whether new/returning counts are displayed per interval or as lifetime totals.
6. **Retention and privacy requests:** owner approval is needed for retention/erasure schedule, backup treatment and profile archival behavior under applicable law and business policy.
7. **Candidate UX:** define whether exact dual-contact candidates are shown and what evidence/reason codes the owner must enter; avoid building contact-search functionality broader than the operational need.
8. **Backfill scale and migration locking:** measure live row count, database capacity and PostgreSQL migration capabilities in staging before choosing online index creation, batch size and rollout window.
9. **Issue boundaries:** confirm COD-475 and COD-476 titles/scope against Linear before implementation; the sequence below is a technical dependency proposal, not a change to issue definitions.

## Testing strategy for follow-on implementation

- **Schema/migration:** upgrade from a populated pre-change database; verify all existing orders, snapshots, payments, refunds and audit records are unchanged; run migration twice/resume backfill; exercise a large fixture, null contacts, missing WhatsApp, unique seed collisions and FK validation.
- **Backfill:** dry-run has no writes; bounded batches resume at every interruption; concurrent workers do not double-link; old API writes are caught up; no email/phone/name groups are auto-merged; all counts reconcile.
- **Checkout:** order, profile and link commit atomically; rollback leaves no profile; idempotent replay creates no second order/profile; simultaneous identical contacts create separate provisional profiles; input validation/rate limits remain intact.
- **Identity decisions:** test exact one/multi-field, shared contact, changed contact, conflicting matches, typos, multiple candidates and malicious submissions; only owner-confirmed action can link; row locks/version checks prevent races; repeated decisions are idempotent and audited; snapshots stay unchanged.
- **Metrics:** table-driven PostgreSQL tests for unpaid, failed, cancelled, on-hold, succeeded, partially/full refunded, pending/ambiguous refunds, open/won/lost disputes, delivery payment and date boundaries/timezone; compare exact integer-kobo results with source payment/refund rows.
- **Authorization/privacy:** unauthenticated, guest-token-only, invalid BFF, expired owner session and CSRF failures cannot read or mutate customer data; public OpenAPI contains no customer routes; responses are no-store and do not include addresses/notes/tokens/provider payloads beyond the specified detail projection.
- **Admin UX/accessibility:** owner list/detail, pagination, empty/unresolved states, identity review confirmation, contact editing, error states, keyboard/accessibility and no-store BFF behavior with synthetic data.

Do not claim production identity accuracy, backup recovery, provider dispute reconciliation or owner acceptance from unit tests. Follow [`docs/testing.md`](testing.md) and record deployment/owner verification separately.

## Recommended implementation sequence for COD-475 and COD-476

1. **Before implementation:** obtain review/approval of this COD-474 design, the support verification procedure, snapshot correction choice, metric/timezone definitions and chargeback source. Confirm the actual titles and scope of COD-475/COD-476.
2. **COD-475 (persistence and API foundation, if that is its assigned scope):** implement reviewed Drizzle schema/forward migration; profile identity status and audit events; nullable order relation; resumable per-order provisional backfill and reconciliation; checkout transaction integration; owner-only API and candidate/decision actions; metric queries; PostgreSQL concurrency, migration, privacy and authorization tests. Deploy expand schema, compatible API, backfill, verify, then enable reads in that order.
3. **COD-476 (owner experience, if that is its assigned scope):** after API contracts are stable, add Admin BFF adapters and customer list/detail/history and explicit review/contact-update flows. Show provisional/unresolved data honestly; do not expose guest purchase history or add public/customer authentication. Do not ship merge/review UI before the owner-approved procedure exists.
4. **Release gate:** staging restore-tested backup, production-sized backfill rehearsal, zero unexplained unlinked orders after catch-up, reconciled payment/refund metrics, owner authorization/privacy review, and owner acceptance. Keep COD-474 open for explicit architecture approval; do not mark it Done as part of this documentation PR.

## Source references

- `apps/api/src/database/schema.ts`: orders and snapshots (233-289); payments and payment events (376-498); refunds (500-595); delivery records (310-349); audit events (773 onward).
- `apps/api/src/commerce/checkout.controller.ts`: validated guest fields and public guest-order token boundary (50-82, 138-149).
- `apps/api/src/commerce/commerce.service.ts`: atomic/idempotent order creation and snapshots (179-295); token-protected single-order read (300-330); internal contact correction (380-414); guest validation (554-600).
- `apps/api/src/commerce/admin-orders.service.ts` and `admin-orders.controller.ts`: current owner order projection, derived payment/refund state and authenticated route boundary.
- `apps/api/src/admin-auth/admin-bff.guard.ts`, `apps/api/src/admin-auth/admin-auth.service.ts`, `apps/web/admin/src/server/`: BFF transport, owner session, CSRF and same-origin boundaries.
- `apps/web/storefront/src/app/api/receipt/[reference]/route.ts`: private receipt cache/referrer headers.
- `apps/api/drizzle/`, `apps/api/drizzle/meta/_journal.json`, `docs/development.md`, `docs/operations.md`: forward migration, rollout, backup and recovery conventions.
- `docs/product-requirements.md`, `docs/architecture.md`, `docs/security.md`, `docs/admin-orders-api.md`, `docs/guest-order-lifecycle.md`, `docs/admin-authentication.md`: approved product constraints and current architecture.
