# COD-485 analytics composition contract

COD-485 contributes query components only: `CustomerAnalyticsService` and `ProductAnalyticsService`. COD-483 owns `AnalyticsModule`, `AnalyticsController`, central `AnalyticsService`, shared period parsing and metadata, response composition, endpoint validation, and fixed Admin BFF helpers. Keep customer identity/cohort logic and historical product ranking logic in the COD-485 services; do not duplicate either in COD-483.

## Shared query executor and overview snapshot

`AnalyticsQueryable` is exported from `operations-analytics.service.ts` and is structurally compatible with `CustomerAnalyticsQueryable` and `ProductAnalyticsQueryable` from COD-485. The central overview opens one PostgreSQL `repeatable read read only` transaction and passes the same `PoolClient` to financial, operational, and customer current/comparison reads. Commit after all three complete. Customer gate unavailability is a returned result and must not reject or roll back financial or operations data.

COD-483 periods use `Date` bounds, while COD-485 `CustomerAnalyticsPeriod` and `ProductAnalyticsPeriod` use ISO strings. Before calling the customer overview service, pass:

```ts
{
  from: period.from.toISOString(),
  to: period.to.toISOString(),
  comparison: {
    from: period.comparison.from.toISOString(),
    to: period.comparison.to.toISOString(),
  },
}
```

`CustomerAnalyticsService.getPeriodCustomers(period, queryable?)` returns either `state: "available"` with `current` and `previous` cohort values (`purchasingCustomers`, `firstTimeCustomers`, `returningCustomers`, and `unlinkedPaidOrders`), or `state: "unavailable"` with `reason: "CUSTOMER_READS_DISABLED"`. The central service maps available cohort counts into its metric envelope and returns the unavailable state unchanged. Do not fabricate zeros for unavailable data.

## Customer trends

`CustomerAnalyticsService.getCustomerTrends(buckets, queryable?)` accepts `CustomerAnalyticsBucket[]`, each with a label and ISO-string half-open bounds. Pass `reportingBuckets(period, grain).map(bucket => ({ label: bucket.label, from: bucket.from.toISOString(), to: bucket.to.toISOString() }))`. Use the same bucket set as financial trends; do not duplicate period, grain, or bucket logic. The service returns a zero-filled result for each provided bucket or the independent `CUSTOMER_READS_DISABLED` unavailable state. Customer trends are period scoped and do not participate in the overview snapshot.

## Product rankings and route ownership

`ProductAnalyticsService.getTopProducts(period, { sort, limit }, queryable?)` expects ISO-string half-open period bounds and returns `{ sort, data }` with exact `grossSalesKobo` strings and integer `purchasedUnits`. COD-483 validates `sort` (`revenue` or `units`) and `limit` (1–10), parses the period with the shared period engine, and wires the result to the fixed `/v1/admin/analytics/products` route plus its fixed same-origin Admin BFF route. The controller must use the same owner-session authorization path as the four existing analytics endpoints. Unknown and duplicate query keys remain rejected; successful responses and errors retain the documented envelope and privacy headers.

## Semantics to preserve

Both query components consume COD-482 `financialFactsSql`; neither may copy financial eligibility predicates. Customer cohorts use linked customer IDs only, complete eligible purchase history, and a separate count for unlinked eligible paid orders. The read gate must not block financial or product analytics. Product rankings use eligible historical order-item snapshots, stable IDs and deterministic sorting; they remain gross, do not allocate refunds to items, and do not substitute current catalogue values for snapshots.

## Integrated contract status

The services are now registered in the existing `AnalyticsModule`. `AnalyticsService` passes the same repeatable-read `PoolClient` to financial, operations, and customer overview reads, and commits only after all three return. It maps available customer current/previous counts to the shared `{ value, previous, changePercent, changeReason }` metric shape; `CUSTOMER_READS_DISABLED` passes through unchanged. The financial and product services remain callable regardless of customer gate state.

Trends call `reportingBuckets` once and provide those same ordered, partial-edge ISO bounds to customer and financial trend queries. The products response is `{ data: { asOf, period, comparison, sort, data } }`, uses the shared period parser, and accepts only `sort=revenue|units` and `limit=1..10`. The API and Admin BFF both authorize through the existing owner-session path, allow only fixed endpoint-specific parameters, and apply no-store/referrer privacy headers. The fixed Admin handler is `/api/admin/analytics/products`.

Focused service composition tests and the isolated PostgreSQL API suite cover these seams. This document remains the COD-483/COD-485 boundary record; the query services own all customer identity, gate, product ranking, and financial eligibility semantics. No new migrations, indexes, environment variables, or infrastructure are introduced.
