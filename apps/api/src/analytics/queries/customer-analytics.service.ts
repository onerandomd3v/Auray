import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { DATABASE_POOL } from "../../database/readiness.js";
import { financialFactsSql } from "../../reporting/financial-facts.js";

export type CustomerAnalyticsQueryable = Pick<Pool | PoolClient, "query">;
export type CustomerAnalyticsPeriod = Readonly<{
  from: string;
  to: string;
  comparison: Readonly<{ from: string; to: string }>;
}>;
export type CustomerAnalyticsBucket = Readonly<{ label: string; from: string; to: string }>;
export type CustomerCohortValues = Readonly<{
  purchasingCustomers: number;
  firstTimeCustomers: number;
  returningCustomers: number;
  unlinkedPaidOrders: number;
}>;
export type AvailableCustomerCohort = Readonly<{
  state: "available";
  current: CustomerCohortValues;
  previous: CustomerCohortValues;
}>;
export type UnavailableCustomerCohort = Readonly<{
  state: "unavailable";
  reason: "CUSTOMER_READS_DISABLED";
}>;
export type CustomerCohortResult = AvailableCustomerCohort | UnavailableCustomerCohort;
export type CustomerCohortBucket = CustomerAnalyticsBucket & CustomerCohortValues;
export type AvailableCustomerBuckets = Readonly<{
  state: "available";
  buckets: readonly CustomerCohortBucket[];
}>;
export type UnavailableCustomerBuckets = UnavailableCustomerCohort;
export type CustomerTrendResult = AvailableCustomerBuckets | UnavailableCustomerBuckets;

type CohortRow = {
  scope: "current" | "previous";
  purchasing_customers: string;
  first_time_customers: string;
  returning_customers: string;
  unlinked_paid_orders: string;
};
type TrendRow = {
  bucket_index: number;
  purchasing_customers: string;
  first_time_customers: string;
  returning_customers: string;
  unlinked_paid_orders: string;
};

@Injectable()
export class CustomerAnalyticsService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async getPeriodCustomers(
    period: CustomerAnalyticsPeriod,
    queryable?: CustomerAnalyticsQueryable,
  ): Promise<CustomerCohortResult> {
    if (!customerReadsEnabled()) return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" };
    const executor = queryable ?? this.requirePool();
    const result = await executor.query<CohortRow>(`
      with facts as (${financialFactsSql}),
      eligible_orders as (
        select f."orderId" as order_id,o.customer_id,min(f."capturedAt") as purchased_at
          from facts f join orders o on o.id=f."orderId"
         where f."factType"='capture' and f."capturedAt" is not null
         group by f."orderId",o.customer_id
      ), first_purchases as (
        select customer_id,min(purchased_at) as first_purchase_at
          from eligible_orders where customer_id is not null group by customer_id
      ), periods as (
        select 'current'::text as scope,$1::timestamptz as period_from,$2::timestamptz as period_to
        union all
        select 'previous'::text,$3::timestamptz,$4::timestamptz
      )
      select p.scope,
             count(distinct e.customer_id) filter(where e.customer_id is not null)::text as purchasing_customers,
             count(distinct e.customer_id) filter(where e.customer_id is not null and fp.first_purchase_at>=p.period_from and fp.first_purchase_at<p.period_to)::text as first_time_customers,
             count(distinct e.customer_id) filter(where e.customer_id is not null and fp.first_purchase_at<p.period_from)::text as returning_customers,
             count(distinct e.order_id) filter(where e.customer_id is null)::text as unlinked_paid_orders
        from periods p left join eligible_orders e on e.purchased_at>=p.period_from and e.purchased_at<p.period_to
        left join first_purchases fp on fp.customer_id=e.customer_id
       group by p.scope`, [period.from, period.to, period.comparison.from, period.comparison.to]);

    const rows = new Map(result.rows.map((row) => [row.scope, mapCohort(row)]));
    const current = rows.get("current");
    const previous = rows.get("previous");
    if (!current || !previous) throw invalidData();
    return { state: "available", current, previous };
  }

  async getCustomerTrends(
    buckets: readonly CustomerAnalyticsBucket[],
    queryable?: CustomerAnalyticsQueryable,
  ): Promise<CustomerTrendResult> {
    if (!customerReadsEnabled()) return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" };
    if (buckets.length === 0) return { state: "available", buckets: [] };
    const executor = queryable ?? this.requirePool();
    const descriptor = JSON.stringify(buckets.map((bucket, bucketIndex) => ({
      bucket_index: bucketIndex,
      bucket_from: bucket.from,
      bucket_to: bucket.to,
    })));
    const result = await executor.query<TrendRow>(`
      with facts as (${financialFactsSql}),
      eligible_orders as (
        select f."orderId" as order_id,o.customer_id,min(f."capturedAt") as purchased_at
          from facts f join orders o on o.id=f."orderId"
         where f."factType"='capture' and f."capturedAt" is not null
         group by f."orderId",o.customer_id
      ), first_purchases as (
        select customer_id,min(purchased_at) as first_purchase_at
          from eligible_orders where customer_id is not null group by customer_id
      ), buckets as (
        select b.bucket_index,b.bucket_from,b.bucket_to
          from jsonb_to_recordset($1::jsonb) as b(bucket_index integer,bucket_from text,bucket_to text)
      )
      select b.bucket_index,
             count(distinct e.customer_id) filter(where e.customer_id is not null)::text as purchasing_customers,
             count(distinct e.customer_id) filter(where e.customer_id is not null and fp.first_purchase_at>=b.bucket_from::timestamptz and fp.first_purchase_at<b.bucket_to::timestamptz)::text as first_time_customers,
             count(distinct e.customer_id) filter(where e.customer_id is not null and fp.first_purchase_at<b.bucket_from::timestamptz)::text as returning_customers,
             count(distinct e.order_id) filter(where e.customer_id is null)::text as unlinked_paid_orders
        from buckets b left join eligible_orders e on e.purchased_at>=b.bucket_from::timestamptz and e.purchased_at<b.bucket_to::timestamptz
        left join first_purchases fp on fp.customer_id=e.customer_id
       group by b.bucket_index order by b.bucket_index`, [descriptor]);

    const rows = new Map(result.rows.map((row) => [row.bucket_index, mapCohort(row)]));
    return {
      state: "available",
      buckets: buckets.map((bucket, bucketIndex) => {
        const values = rows.get(bucketIndex);
        if (!values) throw invalidData();
        return { ...bucket, ...values };
      }),
    };
  }

  private requirePool(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }
}

export function customerReadsEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment.CUSTOMERS_READS_ENABLED === "true";
}

function mapCohort(row: CohortRow | TrendRow): CustomerCohortValues {
  return {
    purchasingCustomers: safeCount(row.purchasing_customers),
    firstTimeCustomers: safeCount(row.first_time_customers),
    returningCustomers: safeCount(row.returning_customers),
    unlinkedPaidOrders: safeCount(row.unlinked_paid_orders),
  };
}

function safeCount(value: string): number {
  if (!/^\d+$/.test(value)) throw invalidData();
  const count = BigInt(value);
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) throw invalidData();
  return Number(count);
}

function invalidData(): ServiceUnavailableException {
  return new ServiceUnavailableException({ code: "ANALYTICS_DATA_INVALID" });
}
