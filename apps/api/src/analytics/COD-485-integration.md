# COD-485 analytics integration seam

COD-483 owns `AnalyticsModule`, `AnalyticsController`, `AnalyticsService`, shared period parsing, and the `/v1/admin/analytics/{overview,trends,inventory,recent-orders}` endpoints. Financial queries consume `financialFactsSql` from `reporting/financial-facts.ts`; operations and inventory remain delegated to `OperationsAnalyticsService` and `queryInventoryAnalytics` respectively.

COD-485 owns the additive `queries/product-analytics.ts` and `queries/customer-analytics.ts` components. Once those components are merged, the central `AnalyticsService` should inject them and compose the documented customer cohort state into overview/trend responses, and add `GET /v1/admin/analytics/products` with its strict sort/limit/period validation. Customer reads must use the existing `CUSTOMERS_READS_ENABLED` gate; product rankings must use snapshot names and must not allocate refunds to items. Neither component should introduce another module, controller, period parser, or financial eligibility SQL.

Until COD-485 is available, this integration intentionally returns no fabricated customer or product values and does not use `CUSTOMER_READS_DISABLED` to disguise missing implementation. The cross-workstream endpoint wiring remains incomplete and the PR must remain draft.
