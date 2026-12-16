import type { InventoryAnalytics } from "./queries/inventory-analytics.js";
import type { FinancialTrendBucket } from "./queries/financial-analytics.service.js";
import type { OperationsCounts, RecentOrder } from "./queries/operations-analytics.service.js";
import type { CustomerTrendResult, UnavailableCustomerCohort } from "./queries/customer-analytics.service.js";
import type { ProductRanking } from "./queries/product-analytics.service.js";
import type { ReportingPeriod, TrendGrain } from "./reporting-period.js";

export type AnalyticsMetricDto<Value extends string | number | null> = Readonly<{
  value: Value;
  previous: Value;
  changePercent: number | null;
  changeReason: string | null;
}>;
export type AnalyticsPeriodDto = Readonly<{
  period: Readonly<{ key: ReportingPeriod["key"]; timezone: ReportingPeriod["timezone"]; from: string; to: string; complete: boolean }>;
  comparison: Readonly<{ from: string; to: string }>;
}>;
export type OverviewAnalyticsDto = AnalyticsPeriodDto & Readonly<{
  asOf: string;
  metrics: Readonly<{
    grossSalesKobo: AnalyticsMetricDto<string>;
    confirmedRefundsKobo: AnalyticsMetricDto<string>;
    netProductRevenueKobo: AnalyticsMetricDto<string>;
    paidOrders: AnalyticsMetricDto<number>;
    grossAverageOrderValueKobo: AnalyticsMetricDto<string | null> & Readonly<{ grossSalesKobo: string; paidOrderCount: number }>;
  }>;
  customers: UnavailableCustomerCohort | Readonly<{
    state: "available";
    purchasingCustomers: AnalyticsMetricDto<number>;
    firstTimeCustomers: AnalyticsMetricDto<number>;
    returningCustomers: AnalyticsMetricDto<number>;
    unlinkedPaidOrders: AnalyticsMetricDto<number>;
  }> | Readonly<{ state: "not_authorized" }>;
  operations: Readonly<{ asOf: string } & OperationsCounts>;
}>;
export type TrendsAnalyticsDto = AnalyticsPeriodDto & Readonly<{
  asOf: string;
  grain: TrendGrain;
  buckets: readonly FinancialTrendBucket[];
  customers: CustomerTrendResult | Readonly<{ state: "not_authorized" }>;
}>;
export type ProductsAnalyticsDto = AnalyticsPeriodDto & Readonly<{
  asOf: string;
  sort: "revenue" | "units";
  data: readonly ProductRanking[];
}>;
export type InventoryAnalyticsDto = InventoryAnalytics;
export type RecentOrdersAnalyticsDto = Readonly<{ asOf: string; data: readonly RecentOrder[] }>;
export type AnalyticsResponseDto<Data> = Readonly<{ data: Data }>;
