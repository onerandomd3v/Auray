# COD-485 query integration interface

COD-485 adds query components only. `AnalyticsModule`, `AnalyticsController`, the central `AnalyticsService`, period parsing, shared financial facts, and the Admin BFF remain owned by COD-483. Register these providers in the existing module and compose their results from the existing service after the COD-483 integration is available.

## Customer analytics

`CustomerAnalyticsService.getPeriodCustomers(period, queryable?)` accepts the parsed period's explicit half-open UTC `from` and `to` bounds plus its `comparison.from` and `comparison.to` bounds as ISO strings. COD-483's period parser represents these boundaries as `Date` objects, so the central service must call `.toISOString()` on each `from`/`to` Date before passing the period to COD-485. When the central overview is inside its repeatable-read transaction, pass its `PoolClient` as `queryable`. The executor is structurally compatible with the `AnalyticsQueryable` exported by COD-483.

The result is either an available state with `current` and `previous` values for `purchasingCustomers`, `firstTimeCustomers`, `returningCustomers`, and `unlinkedPaidOrders`, or `{ state: "unavailable", reason: "CUSTOMER_READS_DISABLED" }`. The central service can convert those counts into its established metric envelope. The gate result is data and must not abort financial overview composition.

`CustomerAnalyticsService.getCustomerTrends(buckets, queryable?)` takes the resolved trend buckets from COD-483, including each bucket's label and half-open UTC bounds as ISO strings. COD-483's `reportingBuckets(period, grain)` returns Date-based bounds, so map every bucket to `{ label, from: bucket.from.toISOString(), to: bucket.to.toISOString() }` before passing it to COD-485. It returns a zero-filled cohort result for every supplied bucket. Passing resolved bounds avoids duplicating the reporting-period and grain rules in COD-485.

Both customer methods use eligible capture facts and complete eligible purchase history. Each order is reduced to one purchase before customer counting. First-time classification uses the earliest eligible capture across all history. Association corrections naturally restate these results because no cohort state is persisted.

## Product rankings

`ProductAnalyticsService.getTopProducts(period, { sort, limit }, queryable?)` accepts the parsed period's UTC half-open bounds as ISO strings. As for customer analytics, COD-483 must convert each Date boundary with `.toISOString()` before calling this query. It returns `{ sort, data }`, where rows include stable product and variant IDs, historical product name, a variant label derived from the historical size and colour snapshots, those size and colour snapshots, SKU, exact `grossSalesKobo`, and integer `purchasedUnits`.

The query first reduces eligible capture facts to one row per order, then joins order-item snapshots. It groups by product and variant IDs. If historical labels differ for one stable product/variant pair, it uses the label from the most recently captured eligible order in the selected interval, breaking timestamp ties by descending order-item UUID. Revenue sort uses gross kobo descending, then purchased units descending, then product and variant IDs ascending. Units sort uses purchased units descending, then product and variant IDs ascending, without a revenue tie-breaker.

Both components embed `financialFactsSql` from COD-482 and do not copy payment or refund eligibility rules. Product ranking remains gross and does not infer refund allocations or returned units. These query components add no period engine, module, controller, route, BFF helper, shared-file change, migration, or index.
