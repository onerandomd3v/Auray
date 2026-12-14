# Auray Business Analytics and Admin Dashboard Architecture Audit

**Audited repository:** onerandomd3v/Auray  
**Source of truth:** origin/main, refreshed 2026-12-14  
**Commit:** ba07fa7e050a55d7ee522fac3abbbe93d13b7afc (feat(admin): add QR-based MFA enrollment, PR #88)  
**Scope:** Read-only source and migration inspection. This report is the sole deliverable. No application source, schema, or migrations were modified; no production database was queried and no customer rows were read.

## 1. Executive summary

Auray has no analytics API or business overview dashboard today. The Admin root route is a catalogue launcher. The codebase does provide strong foundations: order and item snapshots, payment/refund audit trails, internal customer associations, variant stock reservations, current fulfilment projections, authenticated BFF patterns, and COD-475 financial eligibility logic.

Do not calculate revenue by summing order totals or trusting order/payment status. COD-475’s orderFinancialsSql in apps/api/src/customers/customers.service.ts:142-181 is the strongest existing financial reporting logic. It requires corroborated Bachs reconciliation evidence, exact amount and fee semantics, and excludes orders with disputed, underpaid, or on-hold attempts. It deducts only refunds backed by confirmed Bachs attempts and matching refund events. This SQL is embedded in CustomersService, so dashboard financial calculations should share it through a reporting component.

Material gaps: refunds cannot be attributed to products or order-item lines; inventory has no movement ledger or low-stock threshold; customer reads are feature-gated; reporting timezone, timestamp, refund attribution, comparison and AOV semantics need owner approval. Current operational fulfilment counts are supportable; accurate historical time-in-stage reporting is less certain.

Recommended approach: a focused NestJS AnalyticsModule using the existing PostgreSQL database, shared financial evidence logic, existing fulfilment and order projections, and the existing authenticated Admin BFF. Use a compact overview endpoint with independently loadable trends/product/inventory/recent-order sections. Keep customer metrics independently unavailable when the existing read gate is off. Use integer string kobo, validated bounded ranges, parameterized SQL and no-store responses. Begin with live aggregate queries and measure before adding infrastructure.

## 2. Audited baseline and architecture

The local checkout remained on feat/admin-mfa-qr-enrollment at 28cb899679aaf3306a5a5ae2539779a457ae6f8b, behind refreshed origin/main. It was not switched. git status showed no tracked or untracked modifications at inspection. Findings refer to the fetched main commit above.

Repository guidance reviewed: AGENTS.md, apps/api/AGENTS.md, apps/web/admin/AGENTS.md, README.md, docs/product-requirements.md, docs/architecture.md, docs/development.md, docs/security.md, docs/customer-management.md, docs/admin-orders-api.md, docs/fulfilment-api.md, BRAND.md and apps/web/admin/README.md.

Relevant structure:

| Area | Actual implementation |
|---|---|
| API composition | apps/api/src/app.module.ts:1-22 registers database, auth, catalogue, inventory, policy, commerce, providers, settings and customers. No analytics module exists. |
| Database | apps/api/src/database/schema.ts; PostgreSQL through Drizzle, with some owner services using parameterized pg queries. |
| Payments/status | apps/api/src/commerce/payment.service.ts; apps/api/src/commerce/order-payment-state.sql.ts. |
| Orders/refunds/fulfilment | apps/api/src/commerce/admin-orders.service.ts; apps/api/src/commerce/refund.service.ts; apps/api/src/commerce/fulfilment.service.ts. |
| Customers | apps/api/src/customers/customer-identity.ts and customers.service.ts. |
| Inventory | apps/api/src/inventory/inventory-reservation.service.ts. |
| Admin dashboard | apps/web/admin/src/app/(owner)/page.tsx routes / to catalogue/admin-home.tsx. |
| Admin shell/BFF | apps/web/admin/src/components/admin-shell.tsx; apps/web/admin/src/server/admin-bff.ts and route modules; apps/web/admin/src/app/api/admin/**. |
| Brand/design | packages/brand/tokens.css, packages/brand/ui.css, BRAND.md and DESIGN.md. |

The root page currently says “Manage your catalogue” and links Products, Categories and Add product (apps/web/admin/src/catalogue/admin-home.tsx:8-25). Sidebar navigation already links Dashboard, Products, Categories, Orders, Customers, Fulfilment, Refunds, Policies and Settings (components/admin-shell.tsx:13-23). Existing order details, product/variant stock pages and add-product route provide navigation targets.

The browser talks to same-origin Admin BFF routes. The BFF allowlists API routes and handles cookies, server credentials, CSRF/origin checks and bounded request bodies (src/server/admin-bff.ts). NestJS independently applies AdminBffGuard, AdminNamespaceGuard and owner authentication. New reporting reads belong behind both layers; Next.js must not query PostgreSQL. Private aggregate and recent-order responses should be no-store.

## 3. Database and reporting inventory

The schema source is apps/api/src/database/schema.ts; migrations run through apps/api/drizzle/0028_customer_records.sql. Relevant entities:

| Entity | Columns/relationships and controls | Reporting suitability |
|---|---|---|
| orders (schema.ts:233-265) | Unique checkout_attempt_id/order_reference; order_status pending_payment/paid/on_hold/cancelled/completed; fulfilment_status unfulfilled/processing/dispatched/delivered/returned; nullable customer_id; contact snapshots; product_total_kobo bigint; created_at/updated_at. Indexes on created, customer+created, status+created, policy. | Order creation and product total are durable. updated_at is not a state-transition timestamp. |
| order_items (293-318) | Order/product/variant FKs; product_name_snapshot, sku_snapshot, size_snapshot, color_snapshot; unit_price_kobo, quantity, line_total_kobo. Quantity positive; line total equals unit price × quantity; one order/variant unique; product/variant indexes. | Good source for purchased units and gross item sales, including historical labels. Refunds are not linked to items. |
| payment_attempts (407-463) | Order FK; status; amount_kobo bigint; provider amount/amount-paid/fee decimal strings, currencies, fee bearer and merchant-cost flags; provider refs/session; initiated_at/confirmed_at. Succeeded status has evidence constraints. Unique provider reference/session; partial unique Bachs capture per order in succeeded/on_hold; order-created and reconciliation indexes. | Status alone is insufficient. Exact provider fields and reconciliation events are required. |
| payment_events / provider_webhook_events (482-529) | Provider event IDs, verified signature/processing timestamps, transition details and recorded_at; provider event dedupe and attempt+recorded index. | COD-475 checks matching provider_reconciled_success event details. Event record time is not necessarily provider occurrence time. |
| refund_requests (531-560) | Payment-attempt FK; positive amount_kobo; NGN; requested/pending/ambiguous/succeeded/failed/cancelled; requester, requested_at, updated_at; one active/succeeded request per attempt. | Request status is not proof money moved. |
| refund_attempts/refund_events (563 onward) | Provider reference/refund/charge IDs; requested/refunded/fee strings; status and confirmed_at; event evidence. Added through migrations including 0015_parallel_vision.sql and subsequent refund migrations. | Can confirm refund at order/payment level; cannot allocate by product. |
| customers (267-291; migration 0028) | Internal profile, display/contact, normalized name/email/phone, normalizer_version, source_order_id and created/updated timestamps. orders.customer_id nullable. Normalized contact indexes and unique source order. | Supports linked distinct profiles; association corrections restate history. No public accounts. |
| products/product_variants (59-79, 121-140) | Product name/status/deletion state/published/archive timestamps; variant SKU/size/color/current price/active. | Use item snapshots for historical sales; current values can change. FK restricts hard delete. |
| variant_stock/stock_reservations (142-155, 320-342) | on_hand, reserved, updated_at; reservation quantity/status active/released/consumed/on_hold, expiry/release/consume timestamps; reservation indexes. | Sellable stock is on_hand - reserved. There is no inventory movement ledger. |
| fulfilment/audit | Current order fulfilment state; audit_events action/entity/details/occurred_at (804-815). | Current counts are available. Historic transition reconstruction depends on generic audit records. |
| delivery_quotes/payment events (344-381) | Separate NGN quoted amount/status and manually recorded delivery payment status. | Delivery is paid outside checkout; exclude it from product revenue and AOV. |
| store_settings (818-838) | Singleton business support/contact settings and version. | No reporting timezone or low-stock threshold currently. |

No migration is necessary for the core analytics queries. A configurable threshold has no current field; a global setting can use the existing settings contract only if deliberately extended and reviewed. Otherwise a small migration is needed. Historical stock movement reporting would require new source data and is outside this initial scope.

## 4. Financial metric definitions and implementation evidence

COD-475 is commit 3d8248f, included in audited main. Its financial SQL lives at customers.service.ts:142-181 and is used by customer lifetime summaries at :183-196.

Eligible captures require: succeeded Bachs attempt; NGN order/provider currencies; attempt amount equals order product total; exact two-decimal provider amount matching stored kobo; amount-paid and fee data; confirmed timestamp, provider reference and session; fee bearer/merchant-cost relationship consistent with amount paid; and a provider_reconciled_success event whose checkout, charge, base amount, paid amount, fee and currency match the attempt. Any disputed, underpaid or on_hold attempt on the order excludes that order (:145-162).

Refund subtraction requires succeeded NGN request and succeeded, confirmed Bachs refund attempt; exact requested amount matching request kobo; refunded amount no greater than requested; matching charge/refund/provider references; and provider.refund_succeeded event evidence matching IDs, amounts and currency (:163-178). The result is eligible principal less corroborated refunds (:180-181). Fees validate the transaction but are not subtracted from product revenue. Delivery is separate.

Suggested vocabulary, pending approval:

| Concept | Definition candidate |
|---|---|
| Placed order | Any durable orders row, including unpaid/cancelled/held. |
| Eligible paid order | At least one COD-475-eligible capture with no disputed/underpaid/on_hold attempt. |
| Verified captured product principal | Eligible Bachs amount_kobo backed by reconciliation and amount/fee evidence. |
| Gross product sales | Eligible product principal before confirmed refunds. |
| Confirmed product refunds | COD-475-qualified refunded_amount only. Ignore requested, pending, ambiguous and failed amounts. |
| Net product revenue | Eligible principal minus confirmed product refunds. Do not subtract provider fee unless owner chooses a different definition. |
| Delivery charge | Separately observed/manual and excluded from product metrics. |

The projection in apps/api/src/commerce/order-payment-state.sql.ts:1-19 is for displayed order payment status, not financial eligibility. It gives disputed/underpaid/on_hold precedence, then derives paid/refund states from attempt and refund statuses/totals. It does not verify COD-475’s provider event evidence, exact amount/fee semantics, or all exclusions. Reuse it for UI and workload status only.

PaymentService reconciles provider evidence; schema constraints and partial unique indexes reduce duplicate capture representation (schema.ts:443-458). Initiation retries use idempotency. COD-475 currently sums eligible captures and refund amounts at payment-attempt grain. Any future split-capture support would require revisiting the unique index and aggregation. Later disputes can remove an order from historical eligible revenue under current conservative logic; this restatement behavior needs approval. Status presentation can therefore say paid while the financial report excludes the order.

## 5. Reporting periods and refund attribution

Available timestamps: order placement orders.created_at; capture payment_attempts.confirmed_at; refund refund_attempts.confirmed_at; customer creation customers.created_at; fulfilment audit_events.occurred_at and order updated_at; inventory variant_stock.updated_at and reservation create/release/consume times. Webhook received_at/payment event recorded_at describe system receipt/recording, not provider occurrence.

Decisions required:

1. Revenue date: capture confirmation best reflects confirmed payment; order creation better reflects demand. Do not mix order counts by creation date with revenue by confirmation date under an unqualified “sales” title. Recommend separately labeled metrics.
2. Refund attribution: subtract refunds in their confirmation period for cash movement, or restate original sale period for cohort sales. The first is simpler and audit-friendly; the second rewrites history. Always expose refunds separately and obtain owner/accounting policy approval.
3. Timezone: Africa/Lagos is explicitly documented as the customer reporting/date-display timezone in docs/customer-management.md and is returned by customers.service.ts:204. Treat it as an approved existing reporting convention for dashboard date boundaries unless the owner changes it. Compute local boundaries in Africa/Lagos and query UTC half-open intervals; there is no configurable business timezone field.
4. Period definitions: clarify Today/This week/This month boundaries, week start, and whether Last 7/30 days includes today. Custom end date should be inclusive in UI and converted to exclusive next-day instant.
5. Comparisons: prior equal-duration interval for rolling periods; same elapsed portion of prior week/month for incomplete current periods, or clearly label comparison to full prior periods. Return period metadata.
6. Zero baseline: percentage change undefined when prior value is zero. Return null and a reason/state; do not emit infinity. Both-zero may be represented as 0% only with approval.
7. Bound custom range (recommend maximum 366 days initially), validate from <= to, and choose day/week/month grain based on range with zero-filled buckets.

Current operational counts are as-of query time and must remain distinct from period reporting. Refund by confirmation time and revenue by capture confirmation can be independently grouped.

## 6. Product, customer, order and inventory

### Products

Order snapshots support historical product/variant labels and purchased units. Gross item totals can be grouped against eligible orders. Refunded money has no order-item/product association; accurate net product revenue and units after returns cannot be calculated. Initial options: show top products by gross eligible line value with “gross” label; omit net product rankings; or use an owner-approved explicitly estimated allocation. Recommendation: gross only; do not invent item-level refunds or returned quantities. Purchased units are the only directly supported unit metric. Current status/name should not overwrite historical snapshots.

### Customers

customer-identity.ts contains deterministic normalized matching. CustomersService gates list/detail reads on CUSTOMERS_READS_ENABLED === true (customers.service.ts:137-139). Its lifetime summary uses COD-475 net financials, first/most recent order times, paid-order count, and defines returning as at least two eligible paid orders (183-205). Dashboard period counts should count distinct non-null customer_id values on eligible paid orders. Null associations should be reported as unassociated, not guessed using email/phone. First-time/returning classification needs period and prior-history semantics approval. Audited association corrections mutate historical links and may restate metrics. Preserve conservative identity rules. When the gate is disabled, customer metrics must say unavailable and not block other sections or show zero.

### Orders and fulfilment

AdminOrdersService.list/get already provide paginated order projections and detail; recent order projection includes reference, created date, customer name, product total, payment state and fulfilment. Keep dashboard recent list small and omit contact/address/token fields. Link to existing /orders/[reference].

FulfilmentService defines transitions unfulfilled → processing → dispatched → delivered → returned. AdminOrdersService.fulfilmentQueue has stage counts and the operational eligibility predicate (:93 onward): order paid, latest Bachs attempt succeeded, then eligible non-refund state for early stages or permitted refund-related states for delivered/returned. Reuse/extract this predicate to avoid competing definitions. Cancelled is order status, not fulfilment stage. Pending, failed, disputed, underpaid and held payments should be distinguished. Refund counts should use RefundService request/attempt states, not infer from order status.

### Inventory

Available stock is on_hand - reserved, not raw on_hand. Reservation service uses transactions/locks; ambiguous provider outcomes can keep stock held until resolution. Low/out-of-stock alerts should apply to active variants on products the owner considers saleable; approve treatment of archived/draft products. No threshold is present. A single global integer threshold is simplest initially; per-variant is more precise but expands operational burden. Default and scope require owner choice. No need for inventory movement history for current alerts.

## 7. Admin design and frontend

Admin is Next.js 16.4.5 and React 19.2.0 (apps/web/admin/package.json); no charting dependency or date-range selector exists. It has Tailwind v4, lucide-react and reusable PageHeader, Button, DataTable, Feedback, filter, dialog and pagination components. globals.css imports @auray/brand/tokens.css and ui.css. Preserve Aileron/Poiret typography, existing tokens, colors, sidebar and layout.

A small responsive accessible SVG trend chart using native React is proportionate for this single-owner app; provide text/table summary and accessible labels. CSS bars may suffice for simpler trend display. Avoid adding chart libraries until interaction needs justify one. Reuse formatNaira in orders/presentation.ts where safe, but APIs should return exact kobo strings; add analytics formatting that parses integer strings safely. Force Africa/Lagos formatting only after policy approval.

Dashboard states should distinguish zero data, loading, errors and unavailable sections. Reuse Add Product, product/inventory, Orders and Fulfilment navigation.

## 8. Proposed analytics architecture and API

Add AnalyticsModule/controller/service and focused query helpers under apps/api/src/analytics; register in app.module.ts. Extract COD-475 SQL into a shared financial facts query exposing capture confirmation, principal, verified refund amounts and refund confirmation timestamps. Reuse order-payment-state.sql.ts only for status presentation. Reuse/extract the fulfilment queue eligibility predicate. Aggregate each fact at natural grain before joins to avoid fan-out between items, captures, refunds and event rows.

Recommended combination: compact aggregate overview plus independently loadable focused endpoints, all behind same BFF. Candidate routes:

- GET /v1/admin/analytics/overview?period=last_30_days
- GET /v1/admin/analytics/trends?from=...&to=...&grain=day
- GET /v1/admin/analytics/products?from=...&to=...&sort=revenue&limit=10
- GET /v1/admin/analytics/inventory?limit=10
- GET /v1/admin/analytics/recent-orders?limit=10

Overview contains KPI/comparison/current operations; customer KPI can independently report unavailable. Alternatively each section can be separate. Do not make a single all-or-nothing response depend on CUSTOMERS_READS_ENABLED.

Illustrative contract proposal (not existing API):

    {
      "data": {
        "period": {"key":"last_30_days","from":"UTC instant","to":"UTC instant","timezone":"Africa/Lagos","complete":false},
        "comparison":{"from":"UTC instant","to":"UTC instant"},
        "metrics":{
          "netProductRevenueKobo":{"value":"123456","previous":"100000","changePercent":23.456,"basis":"capture_confirmation_minus_confirmed_refunds"},
          "paidOrders":{"value":12,"previous":10,"changePercent":20},
          "purchasingCustomers":{"state":"available","value":9,"previous":8},
          "averageOrderValueKobo":{"value":"10288","previous":"10000"}
        },
        "operations":{"unfulfilled":2,"processing":1,"dispatched":3,"delivered":8,"returned":0,"cancelled":1,"pendingPayments":2,"failedPayments":1,"refundsPending":1}
      }
    }

Money values must be integer string kobo; choose and document AOV rounding or expose numerator/denominator. Percentages may be decimal JSON numbers; return null with reason when prior value is zero. Include asOf, timezone, range, grain and metric basis. Return valid zero/empty data separately from unavailable/errors. Use stable safe error codes, not internal exception details.

All endpoints: strict allowed query keys; bounded custom ranges, grains and result limits; parameterized SQL; no-store/referrer policy; AdminBffGuard, explicit owner auth, and BFF route allowlisting. No personal customer rows in aggregate endpoints.

## 9. Performance and security

Existing indexes support order created/status/customer queries, attempt order/reconciliation, payment events by attempt, refunds by payment/status, items by product/variant and reservations by variant/status. Confirm actual migration indexes before proposing more.

Likely cost centers (not measured): COD-475 EXISTS probes through events/refunds; repeated eligibility CTEs; date aggregations; scalar subqueries in order projections. No EXPLAIN or production query was run. Use bounded periods and limits, filter on confirmed_at/created_at per approved basis, avoid N+1 calls, preaggregate facts before joins, and fetch recent orders with a small limit. Consider one SQL statement or repeatable-read read-only transaction for consistent overview values; expose asOf. Measure against synthetic/local PostgreSQL first; add indexes only when plans/latency justify them. No Redis, worker, warehouse or materialized view is currently evidenced as needed.

Keep exact monetary arithmetic in bigint/numeric and serialize kobo strings. Validate date ranges and enum values server-side; never interpolate user-controlled SQL, timezones or sort expressions. Do not return guest tokens, delivery addresses, phone/email, provider secrets or webhook payloads. Financial and operational aggregates are owner-sensitive; set no-store. Do not infer financial success from statuses.

## 10. Readiness matrix

| Feature | Existing source/reuse | Missing work and dependency | Migration | Classification / risk |
|---|---|---|---|---|
| Net product revenue | COD-475 SQL | Shared finance facts; approve capture/refund period and label | No | Requires new implementation; highest financial risk |
| Successful paid orders | COD-475 eligibility; order/payment projection | Count eligible orders on approved time basis | No | Reusable with minor adaptation |
| Distinct purchasing customers | customers/order association | Period query; honor read gate; define first/returning | No | Requires new implementation |
| AOV and comparisons | Verified order principal | Decide gross/net denominator, comparison and rounding | No | Requires business decision |
| Reporting presets/custom dates | timestamptz data | Bounded parser, timezone/week/range semantics | No | Requires new implementation and decisions |
| Revenue/order trends | confirmed/created timestamps | Bucket/zero-fill API and basis | No | Requires new implementation |
| Order/fulfilment counts | fulfilmentQueue and order state projections | Reuse exact queue eligibility; cancelled separately | No | Reusable with minor adaptation |
| Pending/failed/refund ops | payment state and RefundService | Define categories; aggregate counts/amounts | No | Reusable with minor adaptation |
| Best sellers by units | order_items quantity/snapshots | Eligible order join; label “purchased units” | No | Requires new implementation |
| Product revenue ranking | order item snapshots | Gross is available; net is not attributable | No | Requires business decision |
| Low/out-of-stock variants | variant_stock and reservations | Use on_hand-reserved; define eligible catalog statuses | No | Requires new implementation |
| Configurable threshold | store_settings only | Choose global/per product/per variant and default | Likely if settings contract not extended | Requires business decision |
| Recent orders | AdminOrdersService list/get | Small, privacy-minimized dashboard projection | No | Reusable with minor adaptation |
| Quick actions/branding | AdminShell, existing routes/tokens | Dashboard composition | No | Already available |
| Customer gate/partial failures | CUSTOMERS_READS_ENABLED | Return unavailable without aborting other sections | No | Reusable with minor adaptation |
| Charts/date controls | Existing React/Tailwind only | Accessible focused components | No | Requires new implementation |

## 11. Workstreams and dependencies

1. **Owner metric decisions:** settle date/refund basis, revenue label, fee treatment, eligible paid orders during disputes, AOV, timezone, period/comparison rules, customer cohort semantics, product gross/net labeling, inventory threshold/default/scope and customer gate behavior.
2. **Shared finance foundation:** extract COD-475 eligibility/refund facts with tests against real isolated PostgreSQL. Preserve existing customer API behavior. This focused high-risk API change precedes financial dashboard work.
3. **Periods and sales analytics:** bounded parser, overview values, comparisons and trends; depends on owner definitions and shared finance.
4. **Operations/recent orders/refunds:** reuse fulfilment eligibility, payment projection and order projection. Can proceed independently of chart UI, but share API contract.
5. **Customer/product analytics:** depends on finance and owner semantics; product ranks limited to gross item value and purchased units unless refund attribution changes.
6. **Inventory alerts:** current sellable-stock query; threshold decision precedes settings/migration.
7. **Admin dashboard UI:** after API contracts; preserve design system and partial loading/unavailable states.
8. **Targeted validation:** PostgreSQL financial/period tests; operational predicate equivalence; BFF authorization/no-store/bounds; accessible responsive UI checks. Automated checks do not establish provider or production acceptance.

Keep shared finance extraction separate for review from UI. Do not create Linear issues until the audit is reviewed and authorized.

## 12. Outstanding owner decisions

1. Revenue date: payment confirmation, order placement or separate metrics?
2. Refund period: confirmation-period cash movement or restated original-sale period?
3. Should net product revenue subtract provider fees? Existing COD-475 does not.
4. How should later disputes/holds affect historical headline results?
5. AOV formula: gross or net; treatment of fully refunded orders; rounding.
6. Approve Africa/Lagos; define week start, last-7/30-day inclusivity and incomplete-period comparisons.
7. Define customer count timestamp, first-time/returning rule, and null-association treatment.
8. Product top revenue: initial gross ranking or defer; accept any explicitly estimated refund allocation?
9. Low-stock threshold scope/default; should draft/archived product stock alert?
10. Confirm customer KPI unavailable while CUSTOMERS_READS_ENABLED is off and other sections continue.
11. Show a financial-exclusion/review count or omit anomalous orders from headlines only?

## 13. Risks, limitations and final recommendations

- Financial correctness is blocked on reusable shared evidence logic and owner metric policy. Do not duplicate SQL or use displayed statuses as proof.
- Item-level net product revenue and units after returns are unsupported by current refund links.
- Customer association corrections can restate historical profile metrics; no as-of association history exists.
- Inventory threshold requires scope/default decision and may require a small migration.
- Historical fulfilment timings rely on generic audit events; current workload counts are stronger than historical stage trends.
- Query costs were assessed by source shape only; no database performance was measured.
- This audit does not establish provider merchant capability, accounting approval, production behavior or deployment readiness.

Recommendations: approve Section 12; extract COD-475 facts with regression tests; date revenue and refunds separately unless owner approves another policy; show initial product rankings as gross and purchased units; use on_hand-reserved for current inventory; reuse fulfilment eligibility; independently degrade customer analytics; preserve the existing Admin BFF and brand system; measure query plans locally before adding indexes or infrastructure. This report is discovery only, not implementation or policy approval.

## Evidence and verification limits

Paths and line references are relative to audited commit ba07fa7e050a55d7ee522fac3abbbe93d13b7afc. Main evidence files include apps/api/src/customers/customers.service.ts, apps/api/src/database/schema.ts, apps/api/src/commerce/order-payment-state.sql.ts, apps/api/src/commerce/admin-orders.service.ts, apps/api/src/commerce/fulfilment.service.ts, apps/api/src/commerce/payment.service.ts, apps/api/src/app.module.ts and Admin home/shell/BFF files. Migrations through 0028 were inventoried. No test suite was run because this task required read-only discovery and source inspection was sufficient. No production database or customer data was accessed.

