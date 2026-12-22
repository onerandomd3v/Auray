# Customer records and owner API

Auray's customer records are internal operational groupings for guest orders. They do not prove a guest's identity and do not authorize public history, sessions, or authentication. Guest receipts remain scoped to one order and its private bearer token. The implemented passwordless portal uses separate verified mailbox identities and explicit order grants; it does not derive access from these internal profiles. See the [customer order portal contract](customer-order-portal.md).

## Matching and persistence

`customers.id` is a random UUID. `orders.customer_id` is nullable during rollout and uses a restrictive foreign key. Existing order contact, WhatsApp, address, note, product, policy, payment, refund, delivery, and guest-token snapshots remain order-scoped. Customer display contacts are seeded from the source order and never overwritten from a later checkout. Email and phone match columns are non-unique indexes. A nullable unique `source_order_id` makes per-order profile creation repeatable.

Normalizer version 1 applies Unicode NFKC, trims and collapses Unicode whitespace, then applies Unicode 15.0 default full case-folding to names. Email is trimmed and case-folded as a complete address; plus tags and dots are retained. Phone values use `@auray/phone-number`: an international prefix is sufficient; a national number is matchable only with an explicit phone-region value. Delivery address country is never used as phone context. Invalid or ambiguous phone values are not matchable. Normalized values are matching keys, not proof of ownership.

Checkout first acquires its existing idempotency lock. Inside the same order transaction it then acquires normalized email and phone advisory transaction locks, sorted by their 64-bit lock keys in a dedicated namespace. Candidate search checks every customer sharing either value. Only one candidate that exactly matches name, email, and phone with no other email/phone candidate may be reused. Missing fields create a separate profile; partial conflicts and multiple full matches also create a separate profile. The order, profile, link, payment records, guest token, and audit record commit atomically. Provider calls remain outside the transaction.

Backfill pre-acquires the full batch's contact locks in the same global order before matching orders in UUID order. This avoids cross-batch cycles while remaining compatible with checkout's per-order sorted contact locks. It uses the same matcher and normalizer as checkout.

## Owner API

Every endpoint is behind the Admin BFF, `AdminBffGuard`, and a live owner session. Responses set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The API does not expose match candidates or normalized keys.

### `GET /v1/admin/customers?page=&pageSize=&q=`

Returns customers with at least one placed order, ordered by first order time and UUID. `page` defaults to 1 and is limited to 10,000; `pageSize` defaults to 25 and is limited to 100; `q` is a bounded literal substring search over profile name, email, phone, and WhatsApp. The response includes `id`, display contacts, first and most recent order instants, placed order count, successful paid-order count, returning-customer flag, lifetime net product spend in integer kobo, currency, page, page size, and total.

### `GET /v1/admin/customers/:customerId?page=&pageSize=`

Returns the same profile summary and a page of associated order history, newest first. History includes each order's own name, email, phone and WhatsApp snapshots, reference and creation instant, order/payment/fulfilment states, product total, capture status, and net product spend. It excludes delivery address, order note, guest credentials, payment provider payloads, and audit details.

The profile's display contacts and WhatsApp value are copied from the order that first created it. Later checkouts never overwrite profile contacts. History retains each later order's distinct name, email, phone, and WhatsApp snapshots; future contact workflows should use the order-scoped values for the order being handled.

### `GET /v1/admin/customers/correction-targets?page=&pageSize=&q=&excludeCustomerId=`

This owner-authenticated lookup is only for the audited order-association correction picker. It returns minimal profile identifiers and contacts for existing profiles with or without associated orders, with bounded literal contact/name search and deterministic pagination. The optional current-profile exclusion is applied before counting and paging. Results do not include order counts or financial metrics; the existing directory and detail endpoints continue to require associated orders.

### Admin Customers workspace

The owner-only Admin workspace is available at `/customers` and `/customers/:customerId`. The directory searches the profile name, email, phone, and WhatsApp through the same-origin BFF with a 120-character input bound and debounced requests. It displays the API's placed-order count, verified successful paid-order count, returning classification, first/most recent order dates, and lifetime net product spend. The browser does not match customers or aggregate spending from the visible history. Spend is formatted from the API's integer-kobo string without converting the amount to a JavaScript number.

The detail page shows paginated associated order snapshots. Use the order's own WhatsApp snapshot for an order-specific message; a missing order number does not fall back to the stored profile number. The separate profile-level WhatsApp action is explicitly general communication. Both actions open a neutral/manual draft in WhatsApp and never send automatically. A paid-order draft awaiting delivery may acknowledge that Auray received payment. That payment-status acknowledgement is separate from sensitive financial information: drafts exclude payment amounts, provider references, receipt credentials and private payment records. They also exclude addresses and notes.

An owner can correct an order association by moving it to an existing profile or creating a separate profile. The action requires a supported reason, explicit confirmation, and the expected current customer ID. A stale conflict refreshes the detail from the API and is never retried automatically. Correction changes only the order-to-profile link; original order contacts and financial records remain unchanged.

Until reconciliation is complete and `CUSTOMERS_READS_ENABLED=true`, list/detail reads return `CUSTOMERS_READS_NOT_READY`. Admin presents an unavailable state and does not substitute a blank directory, sample data, or zero metrics. This UI does not enable the backend gate.

Timestamps are UTC instants in API responses. Customer reporting and date display use `Africa/Lagos` (UTC+01:00); clients must format instants in that timezone. Persisted timestamps remain UTC.

### `POST /v1/admin/orders/:orderReference/customer-association/correction`

Requires the same-origin CSRF check and a live owner session. The body contains `expectedCustomerId` (UUID or `null`), exactly one of `targetCustomerId` or `action: "create_separate_profile"`, and a controlled `reasonCode`. The transaction acquires available email/phone identity locks before locking the order and current/target customer rows, checks the expected current link, changes only `orders.customer_id`, and records old/new IDs, actor, time, and reason. A stale expected link returns a conflict. It cannot edit contacts, merge or delete profiles, or modify order data. The list/detail read gate does not block this narrow, audited owner correction; this is intentional so reconciliation discrepancies can be repaired while customer reads remain unavailable.

## Metrics and financial evidence

- Profile and order counts include placed rows regardless of payment. First/most recent order dates are based on `orders.created_at`.
- A successful paid order requires a currently verified Bachs capture (`payment_attempts` evidence, exact recorded expected product amount and provider currency, actual captured amount consistent with the recorded fee payer and fee, a succeeded `payment_events` reconciliation transition, and confirmation time). Unpaid, underpaid, and unresolved/on-hold/disputed captures do not count as purchases. The payment model records confirmed capture evidence but has no separate bank settlement ledger; lifetime spend is product principal and is not net settlement proceeds.
- Returning means at least two distinct successful paid orders across retained history. An unpaid order does not make a profile returning.
- Lifetime net product spend is confirmed NGN product capture principal in integer kobo minus provider-confirmed refunded principal in integer kobo. Refund deductions are tied to the eligible capture attempt and require succeeded request, attempt, confirmation, currency, charge identity, and refund-event evidence. Delivery, provider fees, pending/ambiguous refunds, and refunds attached to ineligible captures are excluded. A fully refunded order remains a historical paid order but has zero net spend.
- The payment model does not provide an independently durable won/lost chargeback amount for every historical dispute. Currently disputed or on-hold attempts are excluded. The API does not infer dispute outcomes or subtract invented amounts; historical chargeback reconciliation remains a release limitation until durable evidence is added.

## Historical backfill and rollout

The backfill command processes bounded UUID-ordered batches in independent transactions. It defaults to dry-run off, 250 rows, and one batch. Before locking candidate order rows, it acquires available email/phone advisory locks for the batch in sorted order, then rechecks and locks those rows. If a candidate's matching contacts changed between the initial read and locked recheck, that order is skipped without acquiring locks for the new contacts; its unlinked state remains visible for final reconciliation. It waits instead of using `SKIP LOCKED`, so a temporary row lock cannot move an unlinked order behind a persisted checkpoint.

Run a dry-run before application; it does not persist profiles or links. Dry-run simulation carries newly simulated profiles across batches in one invocation and is limited to 10,000 candidate orders per invocation. It reports `mode: dry-run-simulation`, aggregate decision counts, a UUID checkpoint, and the current persisted unlinked-order count; it never reports contacts. A restarted dry-run has no memory of profiles simulated by earlier invocations, so rerun the bounded sample from its beginning to reproduce the estimate. Invalid contacts, exact match, no match, partial contact conflict, and multiple candidates are counted separately.

```bash
# Estimate the next bounded batch without persisting anything
pnpm --filter @auray/api customers:backfill --dry-run --limit=250

# Apply one batch; repeat to resume from remaining unassociated orders
pnpm --filter @auray/api customers:backfill --limit=250

# Simulate at most 10 transactions of 100 rows each
pnpm --filter @auray/api customers:backfill --dry-run --limit=100 --batches=10

# Apply at most 10 transactions of 100 rows each
pnpm --filter @auray/api customers:backfill --limit=100 --batches=10
```

An apply report includes `remainingUnlinkedOrders`. A checkpoint resumes forward progress, but final reconciliation must include an uncursored catch-up sweep from the beginning and continue bounded sweeps until that count is zero. This also catches any old-version order created below an earlier checkpoint. Do not enable reads based only on a cursor reaching the end.

### Deployment procedure

1. Take and verify a backup. Record order totals/status counts, contact completeness, WhatsApp availability, and table size.
2. Apply migration `0028_customer_records` using the normal reviewed migration process.
3. Deploy the compatible API to every instance and drain older instances that can create an order without a customer link.
4. Run dry-run batches, record aggregate counts and elapsed time, then apply bounded batches. Restarting is safe; already linked orders are skipped and each newly seeded profile is protected by `source_order_id` uniqueness. Do not run a whole-history transaction.
5. Run catch-up dry-run and apply sweeps after all old instances are drained. Reconcile profile/match/conflict totals and order totals/statuses; verify no unexplained null links, source-order uniqueness, and the foreign key. Sample historical contacts to confirm only links changed.
6. Set `CUSTOMERS_READS_ENABLED=true` only after reconciliation succeeds. Production Compose and the API environment template explicitly default it to `false`; the API also treats every value other than the exact string `true` as disabled. Customer list/detail return unavailable while the gate is off. The owner-only correction route remains available for audited repairs during reconciliation. If checks fail, keep the read gate off and use forward corrections to repair associations; do not alter historical snapshots.

The backfill is a separately authorized, one-shot operator procedure required during the applicable customer migration rollout. It is not run automatically at API startup, by a migration, or during unrelated deployment operations. Production execution belongs only to that rollout and follows the staged procedure above. Use synthetic isolated PostgreSQL data for rehearsal; automated test suites must not run the production backfill command.
