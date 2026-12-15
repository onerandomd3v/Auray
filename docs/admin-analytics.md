# Admin business analytics contract

**Status: approved implementation contract for COD-481 / COD-480.** This document translates the approved owner rules into API, reporting, and file-ownership boundaries for the follow-on implementation issues. It does not add endpoints, queries, schema, migrations, UI, or runtime behavior by itself. The dated architecture audit is supporting source inspection; COD-480 is authoritative where the two differ.

## Scope and architecture

The approved target is one Business Overview Dashboard at the existing Admin root route (`/`), replacing the current catalogue home when the dashboard work ships. It is not a separate `/analytics` page. The `/api/admin/analytics/*` paths below are authenticated data endpoints consumed by dashboard sections, not browser pages. COD-481 defines their contract only; it does not implement them. The request path remains:

```text
Admin React section -> same-origin Next.js route handler -> authenticated Admin BFF -> NestJS AnalyticsModule -> PostgreSQL
```

The browser never accesses PostgreSQL or API credentials. NestJS validates and authorizes every request independently, even when it comes through the BFF. Analytics reads are owner-sensitive and return `Cache-Control: no-store` and `Referrer-Policy: no-referrer` at both Admin and API boundaries.

Use five independently requested dashboard sections: overview, trends, products, inventory, and recent orders. The overview may combine financial KPIs and current operational counts, but customer metrics have their own `available`/`unavailable` state and cannot make the other overview values fail. Each UI section has its own loading, success/empty, retryable error, and (for gated customer metrics) unavailable states. A valid zero is data, never a proxy for failed or unavailable data.

## Shared financial evidence and metric rules

The shared financial facts implementation is the single source of truth for customer lifetime financial summaries and dashboard analytics. COD-482 extracts the existing COD-475 eligibility/refund evidence now embedded in `CustomersService`; COD-481 consumers must depend on that shared component and must not copy its SQL or use displayed payment status as financial proof. Preserve the existing customer API results while extracting it.

An **eligible capture** is a COD-475 corroborated Bachs capture: succeeded attempt; NGN order/provider currency; exact order-total and provider amount/amount-paid/fee semantics; required confirmation, reference, and session; matching `provider_reconciled_success` evidence; and no disputed, underpaid, or on-hold payment attempt on the order. Confirmed refunds are subtracted only when the COD-475 request, succeeded/confirmed Bachs refund attempt, exact amount and charge/refund/provider references, and `provider.refund_succeeded` evidence all match. Requested, pending, ambiguous, or failed refunds do not reduce reported revenue. Eligibility is conservative: later dispute/hold evidence can remove an order from historical financial results and therefore restate past periods.

| Metric | Contract |
| --- | --- |
| Gross product sales | Sum eligible captured product principal, before confirmed refunds, grouped by capture `confirmed_at`. |
| Confirmed product refunds | Sum only COD-475-confirmed refund principal, grouped by refund `confirmed_at`. |
| Net product revenue | Gross eligible principal less confirmed refunds confirmed in the same reporting interval. It may be negative in a period with refunds and no captures. This is operational reporting, not profit or settlement accounting. |
| Paid orders | Distinct orders with eligible captures, grouped by the eligible capture confirmation time. |
| Gross AOV | Gross eligible sales divided by distinct eligible paid orders for the same interval. Include fully refunded historical purchases in both gross numerator and paid-order denominator. Return `null` when the denominator is zero. Round half up to the nearest kobo; also expose gross numerator and order denominator so the displayed value is auditable. |
| Payment review | Distinct orders with any disputed, underpaid, or on-hold payment attempt. Show this review count as a separate current indicator; such orders are excluded from eligible financial headlines. |

Provider fees validate evidence but are not deducted from revenue. Delivery quotes and off-site delivery payment observations are excluded from all product revenue and AOV. Order/payment display projections remain appropriate for operational status only.

Aggregate at each source's natural grain before joining: captures/orders, refunds, order items, and current inventory/operations must not multiply one another through fan-out joins. Preserve integer/bigint/numeric arithmetic internally. Serialize every money amount as a base-10 integer string in kobo (including zero and negative net revenue); never use floating point for money. Counts are non-negative JSON integers. Percent changes are JSON decimal numbers or `null`; use full precision in API calculations and round only for display.

## Reporting periods and comparisons

All date filters use the fixed reporting timezone `Africa/Lagos`. Interpret local calendar boundaries in that IANA zone, convert them to UTC instants, and query half-open intervals `[from, to)`. Return both UTC instants and the timezone. Do not depend on the API host timezone.

Supported presets are `today`, `this_week`, `this_month`, `last_7_days`, and `last_30_days`. Today/week/month run from the local start boundary through the request's `asOf` instant. The week starts Monday. Rolling periods include today: their local start is midnight Lagos time six or 29 days before today, through `asOf`. Custom filters use `from` and `to` as inclusive `YYYY-MM-DD` local dates; convert `to` to the next Lagos midnight for the exclusive UTC bound. Require ordered dates and at most 366 inclusive calendar dates.

Equal elapsed duration is the primary comparison invariant: the comparison interval must have the exact elapsed duration of the selected interval. For incomplete calendar presets, preserve calendar alignment by anchoring the comparison end to the corresponding local day and time in the prior calendar period (same weekday for a week; same day for a month). If that day does not exist, clamp the comparison end to the final day of that prior period. Then calculate the comparison start by subtracting the selected interval's exact elapsed duration from that anchored end. Do not independently shift/clamp both bounds, because that can shorten the comparison interval. A clamped month comparison can begin in the month before the prior month; this is intentional to preserve the duration invariant and must be visible in returned bounds. These calendar-aligned comparisons need not be adjacent to the selected interval. For example, at noon Lagos time on March 20, month-to-date is `[Mar 1 00:00, Mar 20 12:00)` (19 days 12 hours); the aligned prior-month comparison is `[Feb 1 00:00, Feb 20 12:00)`, also 19 days 12 hours. At noon on March 31, month-to-date is `[Mar 1 00:00, Mar 31 12:00)` (30 days 12 hours); February has no March 31, so the comparison end clamps to Feb 28 12:00 and the exact-duration comparison starts Jan 29 00:00, yielding `[Jan 29 00:00, Feb 28 12:00)` (30 days 12 hours). The latter includes Jan 29–31; reporting only `[Feb 1, Feb 28)` would violate equal elapsed duration. Rolling and custom ranges instead compare with the immediately preceding equal-duration UTC interval. `today` and `this_week` use the corresponding prior local day/week and the same duration. Return explicit comparison bounds and whether the selected interval is complete. A previous value of zero makes percentage change `null` with reason `zero_baseline`; do not emit infinity or a made-up 0%. Percent change for negative net revenue uses the ordinary signed formula `(current - previous) / abs(previous) * 100`, so direction remains interpretable across negative values; the UI must retain the signed percentage and revenue values.

Trend buckets use local calendar dates/weeks/months and are zero-filled for the whole requested interval. Daily grain is used for periods up to 62 calendar days, weekly for 63–180 days, and monthly for 181–366 days; an explicit supported grain can be requested for the trends route. Bucket labels represent local period starts. Gross sales, confirmed refunds, net revenue, and paid orders use their respective confirmation timestamps and are never silently grouped by order creation time.

## Customer, product, inventory, and operational semantics

- **Purchasing customers:** distinct non-null `orders.customer_id` profiles attached to eligible paid orders whose eligible capture confirmation falls in the interval. A profile is first-time when its first eligible purchase is in the interval; returning when it has an eligible purchase before the interval. Do not infer or repair missing links from email/phone. Return `unlinkedPaidOrders` separately. Identity association corrections may restate history.
- **Customer read gate:** if `CUSTOMERS_READS_ENABLED` is not exactly enabled, return customer KPI/trend data as `unavailable` with stable reason `CUSTOMER_READS_DISABLED`; do not return zero and do not fail unrelated sections. Apply the gate to cohort calculations consistently with existing customer read behavior.
- **Product rankings:** rank eligible order-item snapshots by gross eligible item value and purchased quantity before returns. Use historical product/variant name and SKU snapshots, label revenue as gross, and do not invent item-level refund allocation or returned units. Break ties by purchased units descending, then stable product/variant identifier ascending. `sort` is `revenue` or `units`; default `revenue`.
- **Inventory alerts:** current available quantity is `on_hand - reserved`. Apply the single global configurable integer threshold (default `5`) only to active variants of published, non-deleted products. `available = 0` is `out_of_stock`; `1..threshold` is `low_stock`; larger values are not alerted. Show zero-stock separately. Inventory is an as-of-now snapshot, not date-filtered. Persist/configure the threshold through the existing business settings ownership in the inventory/settings implementation workstream; analytics only reads the effective setting. A missing setting resolves to `5`.
- **Current operations:** fulfilment stage counts and pending/failed payment, refund, and payment-review counts are evaluated at `asOf`, never constrained by the selected analytics period. Reuse the exact eligibility predicate from `AdminOrdersService.fulfilmentQueue` for unfulfilled/processing/dispatched/delivered/returned counts. Cancelled order count is separate because cancelled is an order status, not a fulfilment stage. Pending/failed payment counts use the existing order payment projection; pending refund counts use refund request/attempt state. Do not present these as historical period counts or reconstruct historical stage duration from `updated_at`.
- **Recent orders:** current latest orders, independent of the period filter, ordered by `created_at DESC, id DESC`. Return only reference, created timestamp, customer display name (or a safe unlinked label), exact product total kobo string, and order/payment/fulfilment display states. Omit email, phone, address, access tokens, provider references, and raw audit/event data. Link to the existing `/orders/[reference]` page.

## HTTP contracts

The paths below are proposed `/v1/admin/analytics` API contracts and same-origin `/api/admin/analytics` BFF paths. All are authenticated `GET` routes. Unknown or duplicate query keys are rejected. Successful responses use `{ "data": ... }`. Every response includes a UTC `asOf` instant. Errors use the repository's safe `{ "error": { "code", "message" } }` shape and never expose SQL, exception text, private identifiers, or customer details.

| Endpoint | Query | Result |
| --- | --- | --- |
| `GET /overview` | `period` preset, or `from` and `to` inclusive custom dates (default `last_30_days`) | Period and comparison metadata; net revenue, gross sales, confirmed refunds, paid orders, gross AOV, payment review count; independently available/unavailable customer cohort; current operations counts. All period KPIs carry current/previous values and change percent where meaningful. |
| `GET /trends` | Same period selection; optional `grain=day\|week\|month` subject to range caps | Period/comparison metadata and ordered zero-filled buckets with bucket `from`/`to`, `grossSalesKobo`, `confirmedRefundsKobo`, `netRevenueKobo`, and `paidOrders`. Customer cohort buckets are separately state-tagged and omitted only when unavailable. |
| `GET /products` | Same period selection; `sort=revenue\|units` (default `revenue`); `limit` 1–10 (default 10) | Gross product/variant snapshot rankings with IDs, snapshot labels/SKU, `grossSalesKobo`, and `purchasedUnits`; includes period metadata and deterministic ordering. |
| `GET /inventory` | `limit` 1–10 (default 10) | `asOf`, effective global `lowStockThreshold`, `outOfStockCount`, `lowStockCount`, and alert rows ordered by available quantity ascending, then stable product/variant IDs. Includes snapshot labels, SKU, on-hand, reserved, available, and alert state. |
| `GET /recent-orders` | `limit` 1–10 (default 10) | `asOf` and the privacy-minimized current recent-order rows described above; no period metadata because the list is not period-filtered. |

The inventory query seam and exported TypeScript response interface are documented in [`inventory-analytics-integration.md`](inventory-analytics-integration.md). The global threshold is stored in the existing versioned store settings row; its default is 5, and the owner setting accepts integers from 0 through 100,000 available units.

The period metadata object is `{ key, timezone, from, to, complete }` with UTC ISO instants and exclusive `to`. `complete` is true only when the selected range covers closed local calendar periods; a preset that ends at the current `asOf` is incomplete. Custom `from`/`to` values are inclusive Lagos calendar dates and may end on today, but may not extend into a future local calendar date. The exclusive bound for a custom range is midnight after the inclusive `to` date. When `to` is today, keep that full-day bound even though it extends beyond `asOf`; mark the period `complete: false`, and treat the unfinished interval from `asOf` to `to` as not yet observed. Do not clip the reported period bound to `asOf`. Once `asOf` reaches the exclusive bound, the same date range is complete. Custom ranges always compare against the immediately preceding interval with the same elapsed UTC duration, including the unfinished final day; do not shorten or shift the comparison to match only elapsed time today. It includes `comparison: { from, to }` for period-scoped responses. `from`/`to` query values are strict calendar dates; clients cannot choose arbitrary timezones or instants. Supply either `period` or both `from` and `to`, never both forms. The comparison policy above applies to every period-scoped endpoint.

Period metrics use a consistent object shape: `{ value, previous, changePercent, changeReason }`. Monetary `value` and `previous` are integer kobo strings or `null` only where the metric definition has no denominator (AOV); `changePercent` is a JSON number or `null`; `changeReason` is `zero_baseline` when null due to comparison denominator. Counts follow the same envelope with integer values. AOV uses the same envelope for current and comparison intervals, and includes `grossSalesKobo` and `paidOrderCount` for the current interval; its value is null only when the corresponding paid-order denominator is zero. The review indicator is an as-of-now distinct order count under `operations`, not a date-filtered financial KPI. Customer cohorts use `{ state: "available", ...metrics }` or `{ state: "unavailable", reason: "CUSTOMER_READS_DISABLED" }`. Empty datasets return zero/empty buckets and lists with `state: "available"`.

Example abbreviated overview:

```json
{
  "data": {
    "asOf": "2026-12-14T12:00:00.000Z",
    "period": {
      "key": "last_30_days",
      "timezone": "Africa/Lagos",
      "from": "2026-11-14T23:00:00.000Z",
      "to": "2026-12-14T12:00:00.000Z",
      "complete": false
    },
    "comparison": {
      "from": "2026-10-16T10:00:00.000Z",
      "to": "2026-11-14T23:00:00.000Z"
    },
    "metrics": {
      "grossSalesKobo": { "value": "123456", "previous": "100000", "changePercent": 23.456, "changeReason": null },
      "confirmedRefundsKobo": { "value": "2500", "previous": "0", "changePercent": null, "changeReason": "zero_baseline" },
      "netProductRevenueKobo": { "value": "120956", "previous": "100000", "changePercent": 20.956, "changeReason": null },
      "paidOrders": { "value": 12, "previous": 10, "changePercent": 20, "changeReason": null },
      "grossAverageOrderValueKobo": { "value": "10288", "previous": "10000", "changePercent": 2.88, "changeReason": null, "grossSalesKobo": "123456", "paidOrderCount": 12 }
    },
    "customers": { "state": "unavailable", "reason": "CUSTOMER_READS_DISABLED" },
    "operations": { "asOf": "2026-12-14T12:00:00.000Z", "unfulfilled": 2, "processing": 1, "dispatched": 3, "delivered": 8, "returned": 0, "cancelled": 1, "pendingPayments": 2, "failedPayments": 1, "pendingRefunds": 1, "paymentReviewOrders": 1 }
  }
}
```

Reject invalid period keys, future custom dates, reversed or overlong ranges, invalid grains/sorts/limits, unknown keys, and duplicate parameters with `422 VALIDATION_FAILED`. Unauthenticated/unauthorized calls remain `401`/`403`; dependency/database failures use stable retryable server errors and are distinct from zero or customer-gate unavailability. BFF route validation must mirror public query bounds and forward only the fixed analytics API paths. Apply the existing BFF protections: owner session, server-only credentials, CSRF/origin checks where applicable, no-store/referrer headers, safe response projection, request timeout, and no browser-visible API origin/key.

## Implementation ownership and dependency boundaries

Keep one owner per shared file during parallel follow-on work. In particular, do not let dashboard workstreams independently edit `AnalyticsModule`, the controller, common query helpers, `app.module.ts`, or the Admin BFF route allowlist.

| Boundary / files | Owner and responsibility |
| --- | --- |
| `apps/api/src/reporting/financial-facts.*` (new shared reporting boundary) and `apps/api/src/customers/customers.service.ts` | COD-482 only: extract and regression-test COD-475 capture/refund evidence; update customer summary to consume it without semantic changes. This is the dependency for all financial analytics. |
| `apps/api/src/analytics/analytics.module.ts`, `analytics.controller.ts`, `analytics.service.ts`, shared DTO/period validation and `apps/api/src/app.module.ts` registration | Initial analytics integration owner (COD-483) owns the module shell, endpoint wiring, shared period parsing/response metadata and the single `AppModule` registration. Other workstreams contribute through service/query files and must not duplicate module/controller registration. |
| `apps/api/src/analytics/queries/financial-analytics.*` | COD-483 owns financial overview and trend queries; depends on COD-482. The shared financial facts API is consumed, never copied. |
| `apps/api/src/analytics/queries/operations-analytics.*`, `apps/api/src/commerce/admin-orders.service.ts` | COD-484 owns recent-order projection and current operations counts. Extract/reuse fulfilment eligibility through a named shared helper; do not alter unrelated order response behavior. Coordinate any shared predicate extraction with the existing service owner. |
| `apps/api/src/analytics/queries/product-analytics.*`, `customer-analytics.*` | COD-485 owns gross snapshot rankings, purchased units, and period customer cohorts/gate result. It consumes shared finance facts and the gate; it must not own finance extraction, edit `CustomersService`, or change identity matching. |
| `apps/api/src/analytics/queries/inventory-analytics.*`, `apps/api/src/settings/*`, settings schema/migration and settings contract when required | COD-486 owns current inventory alerts plus the global threshold default/configuration. Settings schema/migration/API changes belong to settings ownership; analytics only reads the resolved threshold. No migration is part of COD-481. |
| `apps/web/admin/src/server/analytics-routes.ts` (new), `apps/web/admin/src/server/admin-bff.ts` | One Admin BFF integration owner adds analytics API allowlisting/query validation in `admin-bff.ts` and implements fixed route handlers in `analytics-routes.ts`. Other Admin sections consume the new BFF routes; no section adds its own API proxy or edits the shared allowlist independently. |
| `apps/web/admin/src/app/api/admin/analytics/{overview,trends,products,inventory,recent-orders}/route.ts` | Admin integration owner (COD-480 dashboard) owns thin route handlers that delegate to the shared analytics route helpers; keep each path limited to one section. |
| `apps/web/admin/src/app/(owner)/page.tsx` and dashboard section components | Dashboard UI owner owns root composition and section UI only; separate requests and local loading/error states. Do not couple BFF or API behavior to layout components. |

Recommended sequencing: COD-481 contract first; COD-482 shared financial extraction; COD-483 period/financial foundation and module shell; COD-484 operations/recent orders, COD-485 product/customer analytics, and COD-486 inventory/threshold can implement in parallel after agreeing to the named query/service seams. The Admin UI consumes those stable contracts. Resolve shared-file ownership before parallel starts and integrate each workstream through additive query/service files. Measure query plans with local synthetic PostgreSQL data before proposing indexes or infrastructure. Do not add Redis, queues, warehouses, materialized views, historical stock ledgers, item-level refunds, plugin/MCP integration, or AI behavior.

## Planned dashboard presentation contract

When implemented, preserve the existing Admin shell, brand tokens, typography, and navigation. The single root dashboard presents: period filter; net revenue, paid orders, purchasing customers, gross AOV; gross sales, confirmed refunds, and payment-review count; revenue and paid-order trends; current fulfilment workload; gross product rankings by purchased units and gross sales; low/out-of-stock variants; recent orders; and Add product/operational shortcuts. Period filters affect financial, customer, product, and trend sections. They do not affect current inventory, operational workload, or recent orders. Currency is formatted from exact kobo strings only at display time. Trends use accessible native React/SVG or CSS and provide a text/table equivalent; no chart dependency is introduced by this contract. This target UI is not implemented by COD-481.

## Evidence and limits

The code paths motivating this contract are the COD-475 `orderFinancialsSql` in `apps/api/src/customers/customers.service.ts`, order payment projection in `apps/api/src/commerce/order-payment-state.sql.ts`, fulfilment queue in `apps/api/src/commerce/admin-orders.service.ts`, inventory reservation data, and authenticated route allowlisting in `apps/web/admin/src/server/admin-bff.ts`. The architecture audit inspected source/migrations only; it did not query production, measure query plans, verify merchant capabilities, or establish production/owner acceptance. COD-481 is documentation only and introduces no runtime changes.
