# Guest customer identity and historical migration design

**Status: Revised proposal for COD-474 architecture review.** Auray's Customers directory is an internal, owner-only operational view. It groups order records using conservative deterministic contact matching; it does not establish a verified personal identity. A guest's exact contact match is not proof that the person placing an order is the person who placed an earlier order. This proposal adds no customer authentication, OTP, public lookup, or public customer history.

Parent: COD-468 — Customer Management & Order Operations

Source revision: `origin/main` at `7f8ef3f0db4750ebf7ae4413908c4a0eff1d22db` (latest main at this revision). Recheck the source and planned WhatsApp/order-note changes before implementation.

Scope: revised design only. No schema, migration, API, or UI implementation is included in this document change.

## Decision summary

- Add a `customers` table keyed by stable UUID and a nullable during rollout `orders.customer_id` relationship. Once backfill is complete, every order should have one operational profile, including orders whose contacts cannot safely match another profile.
- At checkout and during historical backfill, associate an order to an existing profile only when normalized name, email, and phone all match and there is exactly one unambiguous candidate. If no candidate matches, create a new profile. If contacts conflict, multiple candidates exist, or normalization is uncertain, keep the order separate by creating a separate profile.
- Describe the result as operational record matching, never identity verification. Do not add owner review/verification to every returning checkout. Provide a narrow, audited correction path for an incorrect order-to-profile link.
- Serialize overlapping contact matching inside the existing checkout/backfill transaction with deterministic PostgreSQL advisory transaction locks. Do not use a uniqueness constraint on email or phone, individually or as a composite identity key.
- Preserve all currently stored order contact values. Store the submitted optional WhatsApp number on the order as a snapshot; keep address and notes order-scoped. Do not overwrite an existing customer's contact fields from a later unverified checkout.
- Derive counts, dates, returning-customer status, and spend from orders and payment/refund records. Use Africa/Lagos for reporting periods and date display; keep persisted instants in UTC.
- Keep customer list/history and association-correction operations behind the existing owner Admin BFF and NestJS authorization boundary. Public guest access remains limited to a single order protected by its unguessable token.

## Current implementation findings

### Persistence and checkout

PostgreSQL tables are declared in [`apps/api/src/database/schema.ts`](../apps/api/src/database/schema.ts). `orders` at lines 233-260 stores required `customer_name`, `customer_email`, `customer_phone`, delivery address, product total, policy acceptance, status, and timestamps directly on each order. There is no customer table or order-to-customer foreign key. `order_items` at lines 262-289 stores product, variant, SKU, size, colour, and price snapshots.

`CheckoutController` validates guest name, email, phone, and delivery address in [`apps/api/src/commerce/checkout.controller.ts`](../apps/api/src/commerce/checkout.controller.ts#L50-L82). `CommerceService.checkout` in [`apps/api/src/commerce/commerce.service.ts`](../apps/api/src/commerce/commerce.service.ts#L179-L295) validates input and creates the order, item snapshots, payment attempt, guest token, and audit events in a PostgreSQL transaction. It already has a checkout-idempotency advisory lock and unique idempotency key. Checkout validates input format, not control of an email or phone; contact values remain unverified.

The internal contact-correction method at `commerce.service.ts` lines 384-417 updates current order name/email/phone/address. Its audit event records changed field names, reason code, and verification ID, but not the previous/new values. Preserve the currently persisted order values during customer backfill and do not let profile matching or editing rewrite order fields. Whether original checkout values need a separate immutable snapshot remains a decision for the existing correction workflow.

WhatsApp is not present in the checked-in checkout DTO, `GuestDetailsInput`, `orders` schema, or current Admin order projection. A separate Codex session is implementing WhatsApp numbers and order notes; those fields are planned, not part of the reviewed main revision. Add a nullable order-level WhatsApp snapshot when that work is reconciled. Legacy orders remain valid with no WhatsApp value. WhatsApp is a communication channel and does not participate in identity matching. Keep delivery addresses and planned order notes on the order, not the customer profile.

### Order, payment, refund, and delivery state

`orders.order_status` permits `pending_payment`, `paid`, `on_hold`, `cancelled`, and `completed` (schema lines 252-258); fulfilment has a separate state. `payment_attempts` at schema lines 376-432 use `created`, `pending`, `succeeded`, `failed`, `cancelled`, `disputed`, `underpaid`, and `on_hold`, with provider-evidence constraints for success. `payment_events` records payment transitions (lines 480-498). `refund_requests`, `refund_attempts`, and `refund_events` at lines 500-595 retain refund state and events. Delivery quotes and off-site delivery payment observations are separate (lines 310-349) and are not product spend.

The owner order projection in [`apps/api/src/commerce/admin-orders.service.ts`](../apps/api/src/commerce/admin-orders.service.ts#L10-L99) derives order-level payment/refund status. Customer spend should derive from verified captured product principal and confirmed refunds in integer NGN kobo, not the order's current status, provider fees, or delivery observations.

### Admin authorization and guest privacy

Admin order endpoints in [`apps/api/src/commerce/admin-orders.controller.ts`](../apps/api/src/commerce/admin-orders.controller.ts#L9-L35) use `AdminBffGuard` and live owner-session authentication. The global Admin namespace guard and BFF rules are described in [`docs/admin-authentication.md`](admin-authentication.md); browser requests are proxied by the server-side Admin app.

The public `GET /v1/guest/orders/:orderReference` route in [`apps/api/src/commerce/checkout.controller.ts`](../apps/api/src/commerce/checkout.controller.ts#L138-L149) requires a bearer token; the reference is not authorization. `CommerceService.guestOrder` validates the hashed token and projects one order only. The storefront receipt proxy at [`apps/web/storefront/src/app/api/receipt/[reference]/route.ts`](../apps/web/storefront/src/app/api/receipt/%5Breference%5D/route.ts#L5-L21) sets private no-store and no-referrer headers. Customer search and aggregate purchase history must never be added to public routes.

### Migration conventions

The source schema is Drizzle TypeScript, with forward SQL migrations and a journal in `apps/api/drizzle/`. Existing migrations use named constraints, indexes, and `--> statement-breakpoint` delimiters (for example [`apps/api/drizzle/0026_product_media_orphan_fences.sql`](../apps/api/drizzle/0026_product_media_orphan_fences.sql)). `db:migrate` applies reviewed migrations explicitly; production rollout, backup, and recovery are described in [`docs/development.md`](development.md) and [`docs/operations.md`](operations.md). The API does not run migrations on startup. Run customer backfill as a bounded, observable, resumable operation, not as one large migration transaction.

## Proposed customer persistence

The relationship is one profile to zero or more orders; each order has at most one profile. `customers.id` is a stable random UUID. Add `orders.customer_id UUID` with a restrictive foreign key and a non-unique `(customer_id, created_at, id)` index. Keep it nullable during an expand/backfill rollout; after the catch-up sweep, validate that all placed orders have a profile before considering `NOT NULL` in a later migration.

| Entity | Persisted fields | Purpose |
| --- | --- | --- |
| `customers` | `id UUID`; `display_name`, `email`, `phone`, optional `whatsapp_number`; normalized match-key columns for name/email/phone; `normalizer_version`; nullable `source_order_id UUID UNIQUE`; `created_at`, `updated_at`; optional `archived_at` only if archival is approved | Operational profile and stable identifier. Profile contact values are initialized from the order that creates the profile. Normalized fields are derived search/match keys with **non-unique** indexes. `source_order_id` makes initial creation repeatable and records profile provenance; it is not an identity key. Profiles created by an association correction leave it null. No identity-verified status is stored. |
| `orders` extension | nullable during rollout `customer_id UUID`; nullable `customer_whatsapp_number` snapshot when WhatsApp checkout work is merged | Link the order to one operational profile and preserve the WhatsApp number submitted for that order. Existing contact, address, item, policy, payment, fulfilment, and note data remain order-scoped and unchanged by profile association. |
| Existing `audit_events` | new actions for automatic association and owner correction, recording order ID, old/new customer IDs where applicable, matching-rule version or controlled reason code, actor, and time | Explain how an order was associated or corrected without copying contact details or tokens into audit JSON. Use existing audit persistence rather than a separate identity-verification ledger. |

Do not store first/most recent order dates, order counts, returning status, paid-order counts, or spend as mutable profile counters; derive them from linked orders and payment/refund records. Do not store delivery addresses or order notes in `customers`. A profile's contacts are initialized from its source order and must not be silently overwritten by later unverified checkout submissions. General profile editing and duplicate-management UI are deferred; the minimum correction action changes only the order-to-customer relationship.

### Normalization contract

Use one versioned normalizer shared by checkout and backfill. It must be deterministic and idempotent:

- **Name:** Unicode NFKC, trim, collapse runs of whitespace, and Unicode case-fold. Preserve punctuation; do not use transliteration or fuzzy/token matching.
- **Email:** trim and case-fold the full address. Do not strip plus tags, dots, or provider-specific aliases.
- **Phone:** normalize to E.164 only when an explicit international prefix or an explicit parse region yields one valid, unambiguous number. Do not infer a phone region from a delivery address. If parsing is invalid, conflicting, or uncertain, mark it non-matchable.
- A profile is eligible for automatic matching only when all three normalized keys are available. If any key is missing or uncertain, create a separate profile for the order.

Changing normalization rules requires a versioned backfill/reindex and collision report before deployment. Raw/display contacts are preserved as submitted on orders and as initially stored on profiles. Normalized columns are non-unique indexes only; no unique email, phone, or composite identity constraint is proposed.

### Entity relationships

```text
customers (1) ─────── (0..N) orders (1) ─────── (1..N) order_items
                              │
                              ├── payment_attempts ── refund_requests / refund_events
                              ├── delivery_quotes / delivery_payment_events
                              ├── order contact snapshots (including optional WhatsApp)
                              └── guest_order_tokens (access to this order only)
```

This is an operational grouping of orders. A matching customer ID grants no public or guest access and asserts no verified identity.

## Deterministic matching policy

On every new checkout and historical order backfill, calculate normalized name/email/phone keys. Automatically associate to an existing profile only if all three keys match and there is exactly one unambiguous candidate. Never auto-match by only name, email, phone, or WhatsApp; never use fuzzy matching. A changed contact, shared contact, conflict, duplicate candidate, missing value, or uncertain normalization results in a separate profile for that order. A contact match is an operational record match only; it does not prove the guest is the person who previously used those contact details.

For ambiguity detection, inspect existing profiles sharing a normalized email or phone, then apply the full three-field rule. If a profile has only a partial contact match, treat it as a conflict and do not attach. If multiple profiles have the full triple, do not select one. Create a separate profile for the new/backfilled order and increment an ambiguity/conflict report. A name-only overlap does not create a candidate because names alone are common and are never match credentials. Do not expose candidate details to guests.

| Match evidence | Associate to existing profile? | Action |
| --- | --- | --- |
| One profile matches normalized name, email, and phone; no conflicting email/phone candidate | Yes | Attach order under the transaction's contact locks; do not change profile contacts. Preserve the order's own contact snapshots, including WhatsApp if supplied. |
| No profile has a matching email or phone and no full triple exists | No | Create a new profile from this order and attach it. |
| One or more profiles share email or phone but name/phone/email do not all match | No | Treat as a contact conflict; create a separate profile and report the conflict. |
| More than one profile matches the full triple | No | Treat as ambiguous; create a separate profile and report candidate count. Do not merge/select. |
| Name-only match, email-only match, phone-only match, WhatsApp-only match, or fuzzy similarity | No | Never associate on one field or fuzzy score. |
| WhatsApp differs on an otherwise exact name/email/phone match | Yes, if the three-field match is unique | Associate operationally; keep the submitted WhatsApp on the order and leave existing profile contact values unchanged. WhatsApp neither establishes nor blocks identity matching. |
| Required normalized key missing or uncertain | No | Create a separate profile; preserve the raw order value and report non-matchable data without inventing a normalized value. |

The last WhatsApp row means an order may group to the same operational record while preserving a different contact channel on that order. The profile's initially stored WhatsApp is not silently replaced by a later checkout.

## Checkout matching, concurrency, and idempotency

Keep matching inside `CommerceService.checkout`'s existing PostgreSQL transaction. The sequence is:

1. Validate input, policy, cart, stock, and checkout idempotency as today. Acquire the existing checkout-key idempotency lock. A replay returns the prior order and performs no new profile or order association.
2. Normalize name/email/phone using the shared versioned normalizer. If match keys are incomplete/uncertain, skip lookup and create a separate profile.
3. For matchable contacts, derive advisory transaction-lock keys for normalized email and phone. Acquire both locks in sorted numeric/key order with blocking `pg_advisory_xact_lock`; do not use `pg_try_advisory_xact_lock` for these contact locks, since different idempotency keys for the same returning guest should wait and then reuse the same unique candidate. Names are still compared in the exact query; no name-only lock is necessary.
4. With locks held, query profiles that share the normalized email or phone, including all three exact-match predicates. If and only if exactly one unambiguous profile matches all three keys, reuse its UUID. If no contact candidate exists, or if any partial/conflicting/multiple candidate exists, create a new profile. Do not mutate an existing profile's raw or normalized contact fields.
5. Insert the order and its contact snapshots, including optional order-level WhatsApp, and link it to the selected or newly inserted profile. Commit order, profile, items, payment records, tokens, and audit events atomically. Release advisory locks automatically on commit/rollback.

Acquiring both normalized email and phone locks serializes requests sharing either contact value, including overlapping conflicts. Sort all lock keys in one canonical order to avoid deadlocks. Use a dedicated namespace in the advisory-lock hash. A 64-bit hash collision may serialize unrelated checkouts, but the SQL equality check prevents a false association. Contact locks are not uniqueness constraints. Backfill must use the same namespace and ordering so it cannot race checkout into duplicate profiles for an identical pair.

The existing checkout idempotency key protects retries of one request; the contact locks protect two distinct checkout requests for the same values. Simultaneous identical checkouts with different idempotency keys serialize: the later transaction sees the committed unique profile and attaches to it. Requests with shared/changed contacts serialize on their common email or phone, observe the resulting conflict, and create separate profiles. Do not hold locks across provider network calls; current provider work occurs outside the order-creation transaction.

## Historical backfill

### Backfill rules

- Apply the same normalizer, locks, query, exact-three-field rule, and ambiguity handling as checkout. Backfill must not use a looser grouping rule.
- If one unique exact profile exists, link the order to it. If none exists, create a profile and link the order. If there is a partial conflict, duplicate full match, or uncertain/missing normalized value, create a separate profile and include the reason/count in the dry-run and job report. Never automatically combine conflicting/ambiguous profiles.
- Copy only the currently persisted order contact values into a newly created profile. Do not fabricate a missing value. Legacy orders without WhatsApp remain valid; their WhatsApp snapshot and profile channel are null.
- Do not rewrite/delete existing order fields, item/policy snapshots, payments/refunds, delivery events, notes, tokens, or audit rows. The only update to an existing order is setting the new `customer_id` relationship.
- Keep a unique nullable `source_order_id` on profiles created by a given order so a resumed retry cannot seed a second profile for the same source order. Do not use this field to match people or different orders.

### Deployment and execution sequence

1. **Preflight:** take and verify a backup. Record order totals/status counts, currently persisted contact completeness, WhatsApp availability, and table size. Run a read-only dry run using the exact production normalizer and matching query. Report counts by exact single match, no match, partial conflict, multiple candidates, and non-matchable contacts; do not put raw PII in logs or reports.
2. **Expand schema:** add `customers`, nullable `orders.customer_id`, optional order WhatsApp snapshot, `source_order_id UNIQUE`, normalizer version/keys, and non-unique indexes. Avoid table-wide defaults. Add/validate the FK using a safe staged constraint strategy appropriate to the deployed PostgreSQL version.
3. **Deploy compatible API:** make reads tolerate null links; deploy checkout matching and contact locks to every API instance before backfill begins. Drain old instances that can create orders without a profile link. Do not enable Customers reads as complete yet.
4. **Backfill in bounded transactions:** keyset scan stable order IDs where `customer_id IS NULL`; claim a bounded set using `FOR UPDATE SKIP LOCKED` or a single-worker lease. For each order, obtain its normalized contact locks in canonical order, then run the same matching decision. Insert the new profile with `source_order_id=order.id` only when needed; update only `orders.customer_id`. Commit small bounded batches (initial size such as 250, tuned from staging measurements), checkpoint progress and counts, retry transient failures with bounded backoff, and allow pause/resume. Do not hold a transaction over the entire data set.
5. **Repeat and catch up:** rerunning a batch is safe because the job filters unlinked rows, locks order rows, uses `source_order_id UNIQUE`, and updates links conditionally. Run a final sweep after all old instances have drained; include new checkouts in reconciliation.
6. **Verify then enable reads:** compare pre/post order totals and status counts; ensure no unexplained null `customer_id`; check every source order and one-to-many association; reconcile profile creation/match/conflict counts; validate FK/indexes; sample oldest/newest orders and confirm stored order facts are unchanged. Enable the directory only after all checks pass.

Backfill transactions can process orders sharing contacts in parallel only after taking the same advisory keys; row claims and profile creation remain atomic. A dry run is an estimate if checkout continues concurrently; report its start/end snapshot and rerun after compatible API rollout. Do not execute the job automatically at API startup.

### Correcting a wrong association

Provide a narrow owner-only correction operation for an order association. It must lock the target order and relevant customer rows, accept an expected current `customer_id` to detect stale edits, and either link to an existing profile or create a separate profile from that order's current persisted contact values. In one transaction, update only `orders.customer_id` and write an audit event with order ID, previous/new profile IDs, actor, timestamp, and controlled reason code. Never rewrite order contact/WhatsApp/address/note/item/payment data, delete order records, or silently merge/delete customer profiles. If a bulk correction is ever needed, require explicit bounded scope and separate review; it is outside the initial experience.

If any verification/reconciliation fails, keep the Customers read path disabled and repair only profile rows/associations with an audited forward correction. Preserve order and financial data. Use the existing verified-backup recovery procedure only for broader database integrity failure.

## Owner API contracts

These are proposed contracts, not implemented routes. Put them under `/v1/admin/customers` and `/v1/admin/orders` so the global Admin namespace guard and `AdminBffGuard` apply; add same-origin Admin BFF routes. NestJS authenticates a live owner session on every request. Use `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, bounded pagination/search, strict DTOs, parameterized queries, fixed projections, and no raw provider/audit payloads. Customer routes remain absent from the public OpenAPI surface.

| Method and route | Initial contract |
| --- | --- |
| `GET /v1/admin/customers?page=&pageSize=&q=` | Owner-only list of profiles with at least one placed order. Return stable customer ID, profile display name/email/phone/WhatsApp, first and most recent order dates, placed order count, successfully paid order count, returning flag, and net product spend. Search is bounded and internal. Exclude address, notes, guest tokens, provider data, and match candidates. |
| `GET /v1/admin/customers/:customerId` | Owner-only profile contact projection plus paginated order history. Each order shows its own contact/WhatsApp snapshots, order reference/date, order/payment/fulfilment states, product total and net spend. It does not assert the profile is a verified person and returns no guest token. |
| `POST /v1/admin/orders/:orderReference/customer-association/correction` | Owner-only, higher-risk audited correction. Body supplies `expectedCustomerId`, either `targetCustomerId` or an explicit `create_separate_profile` action, and a controlled reason code. Locks rows, detects stale association, changes only the order's customer link, and returns the resulting IDs. No general profile editing or merge API. |

Do not add a customer candidate endpoint, owner identity-verification workflow, profile contact-editing surface, or broad duplicate-management tools for the initial release. Correct wrong associations using the narrow operation above. A future need for richer CRM features requires separate product and privacy review.

## Customer metrics

All reporting periods and displayed dates use the **Africa/Lagos** business timezone. Persist timestamps as UTC instants; translate local interval boundaries to UTC for database queries and convert results back to Africa/Lagos for display. Use half-open intervals `[start, end)` to avoid boundary double-counting. Do not use server-local timezone.

| Metric | Authoritative calculation |
| --- | --- |
| Total customer profiles | Count distinct customer profiles with at least one placed order, regardless of payment state. A profile is an operational contact grouping, not a count of verified humans. Exclude profiles with no placed orders. |
| Total orders | Count placed order rows created in the reporting interval, regardless of whether unpaid, paid, cancelled, or on hold. Label order volume separately from purchases. |
| Successfully paid orders | For a reporting interval, count distinct orders with a verified successful product capture confirmed in the interval (`payment_events` success evidence plus the existing provider evidence and exact amount/currency validation, using the capture confirmation timestamp). Exclude unpaid/pending, failed, underpaid, cancelled without a capture, on-hold, unresolved, and currently disputed captures until resolution. A redirect is not payment. A later confirmed refund does not erase the historical successful capture, but refunded orders should be separately identifiable. |
| Returning customers | Count profiles with at least two distinct successfully paid orders in retained history. If reporting a period, count profiles with a qualifying successful paid order in that period and at least one earlier qualifying successful paid order. An unpaid first order alone does not make a customer a returning purchaser. |
| First order date | Minimum `orders.created_at` among all placed orders linked to the profile, including unpaid/cancelled orders. This is the first order event, not necessarily the first purchase. |
| Most recent order date | Maximum `orders.created_at` among all placed linked orders; do not substitute update, payment, fulfilment, or refund time. |
| Net product spend | By default, show lifetime net product spend per profile. For a reporting interval, sum verified captured product principal confirmed in that interval, then subtract confirmed successful product refunds resolved in that interval (`refund_requests.status='succeeded'` attached to a verified successful attempt and its success event). Exclude pending/ambiguous refunds until confirmed. Exclude delivery, provider fees, failed/unpaid orders, and unresolved/on-hold captures. Subtract confirmed lost-dispute/chargeback principal only when an authoritative durable record supplies the amount/outcome; treat open disputes as excluded from realized spend pending resolution. |

Unpaid orders count as placed orders and can establish a profile's first/most recent order date, but are not purchases, do not count as successfully paid orders, do not contribute spend, and cannot make a profile returning. A partially refunded order subtracts only confirmed refund amount. A fully refunded order remains historically successfully paid but contributes zero net product spend after full confirmed refund. A current unresolved dispute is excluded from purchase/realized-spend counts until outcome; after a confirmed win, restore the capture, and after a confirmed loss, exclude the reversed principal where the durable dispute record supports it. Delivery quotes and off-site delivery-payment observations never contribute to product spend.

The current schema records payment attempts, payment evidence, disputes and refund records, but confirm whether final won/lost chargeback outcomes and amounts are durably represented before presenting fully reconciled net spend. Until then, label disputed amounts separately and exclude unresolved amounts conservatively; do not fabricate refund rows or infer chargeback amounts from status alone. Derive these metrics in read queries/views; add a materialized/read model only after measured query performance shows it is needed.

## Privacy and security boundaries

- Customer pages and APIs are owner-only behind Admin BFF, host-only owner sessions, server-side authorization, CSRF/Origin protections for corrections, and no-store/no-referrer responses. Preserve the existing API BFF transport check and NestJS owner-session revalidation.
- The directory is not authentication, identity proof, or authorization. An exact normalized triple does not prove the current guest is the same person. Do not display a “verified customer” status or use profile IDs as credentials.
- Do not add customer accounts, OTP, public customer lookup, public customer history, or history access by order reference/email/phone. Guest receipts continue requiring their existing high-entropy per-order token and return only that order.
- Preserve raw per-order contact and WhatsApp snapshots. Customer matching must not rewrite current or historic order contact fields. Keep delivery addresses and notes on the order. Do not copy addresses/notes/tokens into list responses.
- Do not silently overwrite current customer-profile contact values from later checkout submissions. Profile current contact values remain those from profile creation for the initial scope; each later order preserves its own submitted values. General contact editing is deferred.
- Keep audit events minimal: IDs, actor, action, time, controlled reason, matching rule version; avoid PII, search terms, access tokens, and raw provider payloads in logs/audit JSON.
- Bound and validate queries and corrections; use parameterized SQL, rate limits, optimistic expected-current-link checks, row locks, and generic errors where needed. Do not return match conflict details to guests.
- Do not add marketing enrollment, enrichment, or tracking. Confirm data retention, backups, and privacy-request handling under owner-approved policy before release.

## Alternatives considered

| Alternative | Decision |
| --- | --- |
| New profile for every order, even exact full contact matches | Rejected as unnecessary operational overhead. Deterministic all-three-field matching groups clear operational records while acknowledging it does not verify identity. |
| Exact match on only email, phone, name, or WhatsApp | Rejected. Any one field may be shared, changed, recycled, mistyped, or maliciously submitted. |
| Unique email/phone or unique composite contact constraint | Rejected. Contacts can repeat legitimately and ambiguous legacy records must remain representable. Use transaction locks and exact candidate queries, not contact uniqueness. |
| Fuzzy/probabilistic matching or automatic merge of conflicting historical profiles | Rejected. False positives can join private histories; uncertainty creates separate profiles. |
| Manual owner verification for every returning checkout | Rejected for the initial operational directory. Matching is deterministic record association, not a verified identity claim. Keep only a narrow owner correction operation for mistaken links. |
| Customer accounts, OTP, public search/history, or customer portal | Out of scope and would change the guest-only authentication/privacy model. |
| Editable CRM profiles, broad duplicate merge UI, counters | Deferred. Current contact values stay as seeded; safe association correction and derived metrics are enough for the initial feature. |

## Risks and unresolved decisions

1. **Normalization contract:** validate name/email/phone normalization against real-format synthetic cases before implementation. For national-format phone values, current checkout has no dedicated phone-region field; without an explicit reliable region, the normalizer must decline to match rather than guess.
2. **Contact conflicts and profile count:** a changed/shared contact can intentionally create separate profiles; later identical checkouts may also remain separate when more than one conflicting profile is a candidate. This is conservative and may need a limited owner correction, but must not trigger an automatic merge.
3. **Historical contact correction:** existing internal correction overwrites order contact fields and its audit event does not preserve old/new values. Decide whether a separate original snapshot is required before launch; backfill can preserve only values currently present.
4. **WhatsApp and notes:** planned work is not in the reviewed main revision. Reconcile the actual field names and migrations before implementation; store WhatsApp per order, allow null for legacy rows, and keep notes order-scoped.
5. **Chargeback accounting:** verify authoritative won/lost dispute outcome and amount before finalizing net-spend presentation. Until then, exclude unresolved funds.
6. **Timezone:** use Africa/Lagos as specified; confirm interval defaults and date-only display conventions with the owner.
7. **Backfill scale:** measure production-size row counts, lock contention, query plans, batch size, and online index strategy in staging before rollout.
8. **Issue boundaries:** verify COD-475/COD-476 assigned scope before implementation; this sequence is a technical dependency proposal, not a change to issue definitions.

## Testing strategy for implementation

- **Migration/data preservation:** upgrade a populated pre-change database; assert order counts/statuses and every existing contact/address/item/policy/payment/refund/delivery/note/token/audit value remain unchanged; only `customer_id` changes. Verify optional WhatsApp is null for legacy orders.
- **Normalization/matching:** table-test exact triple, case/whitespace/format normalization, uncertain phone parsing, shared email/phone, changed fields, one-field match, WhatsApp differences, no match, multiple exact candidates, partial conflicts, and normalizer-version changes. Only one exact unambiguous triple links.
- **Concurrency/idempotency:** two simultaneous identical checkouts with different idempotency keys create one matching profile and two orders; overlapping email/phone conflict transactions serialize without deadlock and stay separate; same idempotency key replay creates no duplicate order/profile; hash collision only serializes unrelated requests.
- **Backfill:** dry-run performs no writes and reports match/conflict counts; batches resume/replay safely; concurrent worker and checkout share locks; missing WhatsApp/contacts are not fabricated; profile seed uniqueness prevents duplicate retries; final count reconciliation passes.
- **Correction:** stale expected customer ID is rejected; correction links or separates an order transactionally; audit contains old/new IDs and actor/reason; no historical order/customer contact, notes, address, items, or financial record is rewritten/deleted.
- **Metrics:** PostgreSQL cases distinguish placed unpaid orders from purchases; test successful capture, pending/failed/underpaid/cancelled/on-hold/disputed, partial/full confirmed refund, pending refund, chargeback limitation, Africa/Lagos day boundaries, returning thresholds, and delivery exclusion with exact kobo arithmetic.
- **Authorization/privacy:** guest tokens, order references, invalid BFF credentials, expired owner sessions, and missing CSRF cannot read/modify customer records; customer routes are absent from public OpenAPI; responses are no-store and omit notes/address/tokens/provider payloads except order-scoped contacts needed in owner history.
- **Admin UX:** synthetic-data tests cover directory list/detail/history, WhatsApp display per order, empty/unpaid/returning states, correction confirmation and stale-link errors, pagination, keyboard/accessibility and BFF behavior. Do not build general CRM/edit/merge screens.

Do not claim production identity accuracy, chargeback reconciliation, backup recovery, or owner acceptance from automated tests alone. Follow [`docs/testing.md`](testing.md) and record deployment evidence separately.

## Recommended implementation sequence for COD-475 and COD-476

1. Approve this COD-474 design and settle the phone-normalization context, current correction snapshot choice, chargeback ledger, reporting interval defaults, and WhatsApp field contract. COD-474 remains open until explicit architecture approval.
2. **COD-475 — persistence and API foundation, if that matches its assigned scope:** add reviewed Drizzle schema and expand migration; implement versioned exact matching and shared advisory locks in checkout; persist the required order-level WhatsApp snapshot as that field is reconciled with the parallel work; implement bounded dry-run/resumable backfill and reconciliation; add derived metrics and owner-only list/detail/correction API; test migration, matching conflicts, idempotency/concurrency, money, audit, and authorization. Roll out expand schema, compatible API on all instances, drain old versions, backfill, reconcile, then enable reads.
3. **COD-476 — owner Customers experience, if that matches its assigned scope:** add Admin BFF adapters and a focused directory/detail/history view for contact information, order history, returning status/spend, and order-scoped WhatsApp communication. Add only the narrow correction flow needed for safe association repair. Do not add customer auth, OTP, manual verification at every checkout, general profile editing, or extensive duplicate-management UI.
4. **Release gate:** staging backup/restore evidence, production-sized backfill rehearsal, no unexplained unlinked orders, reconciled kobo metrics and dispute limitations, owner authorization/privacy review, and owner acceptance. Do not merge this architecture PR or mark COD-474 Done as part of implementation approval.

## Source references

- `apps/api/src/database/schema.ts`: orders and item snapshots (233-289); delivery records (310-349); payments and payment events (376-498); refunds (500-595); audit events (773 onward).
- `apps/api/src/commerce/checkout.controller.ts`: guest validation and token-protected guest read (50-82, 138-149).
- `apps/api/src/commerce/commerce.service.ts`: transactional/idempotent checkout (179-295); private single-order read (300-330); mutable contact correction and audit shape (384-417); input validation (554-600).
- `apps/api/src/commerce/admin-orders.service.ts` and `admin-orders.controller.ts`: owner order projection and derived payment/refund state.
- `apps/api/src/admin-auth/admin-bff.guard.ts`, `apps/api/src/admin-auth/admin-auth.service.ts`, `apps/web/admin/src/server/`: BFF transport, owner session, CSRF and same-origin boundaries.
- `apps/web/storefront/src/app/api/receipt/[reference]/route.ts`: private receipt cache/referrer headers.
- `apps/api/drizzle/`, `apps/api/drizzle/meta/_journal.json`, `docs/development.md`, `docs/operations.md`: migration, rollout, backup and recovery conventions.
- `docs/product-requirements.md`, `docs/architecture.md`, `docs/security.md`, `docs/admin-orders-api.md`, `docs/guest-order-lifecycle.md`, `docs/admin-authentication.md`: approved product constraints and current architecture.
