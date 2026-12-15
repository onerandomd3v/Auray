import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { DATABASE_POOL } from "../../database/readiness.js";
import { financialFactsSql } from "../../reporting/financial-facts.js";
import type { ReportingPeriod } from "../reporting-period.js";

type Totals = { gross: string; refunds: string; orders: string };
type PeriodTotals = { current_gross:string; current_refunds:string; current_orders:string; previous_gross:string; previous_refunds:string; previous_orders:string };
type BucketRow = { bucket_from: Date; bucket_to: Date; gross: string; refunds: string; orders: number };
export type Metric = { value: string | number | null; previous: string | number | null; changePercent: number | null; changeReason: "zero_baseline" | null };

@Injectable()
export class FinancialAnalyticsService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async overview(period: ReportingPeriod, executor: Pick<Pool|PoolClient,"query"> = this.requirePool()) {
    const result=await executor.query<PeriodTotals>(`with facts as (${financialFactsSql}), bounds as (
      select $1::timestamptz cf,$2::timestamptz ct,$3::timestamptz pf,$4::timestamptz pt)
      select coalesce(sum(f."capturedPrincipalKobo"::numeric) filter(where f."factType"='capture' and f."capturedAt">=b.cf and f."capturedAt"<b.ct),0)::text current_gross,
        coalesce(sum(f."refundedAmountKobo"::numeric) filter(where f."factType"='confirmed_refund' and f."refundConfirmedAt">=b.cf and f."refundConfirmedAt"<b.ct),0)::text current_refunds,
        count(distinct f."orderId") filter(where f."factType"='capture' and f."capturedAt">=b.cf and f."capturedAt"<b.ct)::text current_orders,
        coalesce(sum(f."capturedPrincipalKobo"::numeric) filter(where f."factType"='capture' and f."capturedAt">=b.pf and f."capturedAt"<b.pt),0)::text previous_gross,
        coalesce(sum(f."refundedAmountKobo"::numeric) filter(where f."factType"='confirmed_refund' and f."refundConfirmedAt">=b.pf and f."refundConfirmedAt"<b.pt),0)::text previous_refunds,
        count(distinct f."orderId") filter(where f."factType"='capture' and f."capturedAt">=b.pf and f."capturedAt"<b.pt)::text previous_orders
      from facts f cross join bounds b`,[period.from,period.to,period.comparison.from,period.comparison.to]);
    const row=result.rows[0];
    if(!row)throw new ServiceUnavailableException({code:"ANALYTICS_DATA_INVALID"});
    const current:Totals={gross:row.current_gross,refunds:row.current_refunds,orders:row.current_orders};
    const previous:Totals={gross:row.previous_gross,refunds:row.previous_refunds,orders:row.previous_orders};
    const gross = BigInt(current.gross), refunds = BigInt(current.refunds), prevGross = BigInt(previous.gross), prevRefunds = BigInt(previous.refunds);
    const net = gross - refunds, prevNet = prevGross - prevRefunds;
    const orders = Number(current.orders), prevOrders = Number(previous.orders);
    const aov = orders ? ((gross * 2n + BigInt(orders)) / (BigInt(orders) * 2n)).toString() : null;
    const prevAov = prevOrders ? ((prevGross * 2n + BigInt(prevOrders)) / (BigInt(prevOrders) * 2n)).toString() : null;
    return { period, metrics: {
      grossSalesKobo: metric(gross.toString(), prevGross.toString()),
      confirmedRefundsKobo: metric(refunds.toString(), prevRefunds.toString()),
      netProductRevenueKobo: metric(net.toString(), prevNet.toString()),
      paidOrders: metric(orders, prevOrders),
      grossAverageOrderValueKobo: { ...metric(aov, prevAov), grossSalesKobo: gross.toString(), paidOrderCount: orders },
    } };
  }

  async trends(period: ReportingPeriod, grain?: "day" | "week" | "month") {
    const days = Math.ceil((Date.parse(period.to) - Date.parse(period.from)) / 86_400_000);
    const unit = grain ?? (days <= 62 ? "day" : days <= 180 ? "week" : "month");
    if ((unit === "day" && days > 62) || (unit === "week" && days > 180) || (unit === "month" && days > 366)) throw new RangeError("Unsupported analytics grain for reporting range.");
    const result = await this.requirePool().query<BucketRow>(`
      with bounds as (select $1::timestamptz as lo,$2::timestamptz as hi),
      buckets as (select generate_series(date_trunc($3, lo at time zone 'Africa/Lagos'), date_trunc($3, (hi - interval '1 millisecond') at time zone 'Africa/Lagos'), ('1 '||$3)::interval) as local_from from bounds),
      facts as (select * from (${financialFactsSql}) f),
      grouped as (
        select date_trunc($3, coalesce(f."capturedAt", f."refundConfirmedAt") at time zone 'Africa/Lagos') local_from,
          coalesce(sum(f."capturedPrincipalKobo"::numeric) filter(where f."factType"='capture'),0)::text gross,
          coalesce(sum(f."refundedAmountKobo"::numeric) filter(where f."factType"='confirmed_refund'),0)::text refunds,
          count(distinct f."orderId") filter(where f."factType"='capture')::int orders
        from facts f,bounds b where (f."capturedAt">=b.lo and f."capturedAt"<b.hi) or (f."refundConfirmedAt">=b.lo and f."refundConfirmedAt"<b.hi)
        group by 1)
      select greatest(b.local_from at time zone 'Africa/Lagos',bounds.lo) as bucket_from,
        least((b.local_from + ('1 '||$3)::interval) at time zone 'Africa/Lagos',bounds.hi) as bucket_to,
        coalesce(g.gross,'0') gross,coalesce(g.refunds,'0') refunds,coalesce(g.orders,0) orders
      from buckets b cross join bounds left join grouped g using(local_from) order by b.local_from`, [period.from, period.to, unit]);
    const resultBuckets = result.rows.map((r) => {
      const gross = BigInt(r.gross), refunds = BigInt(r.refunds);
      return { from:r.bucket_from.toISOString(), to:r.bucket_to.toISOString(), grossSalesKobo: String(gross), confirmedRefundsKobo: String(refunds), netRevenueKobo: String(gross - refunds), paidOrders: Number(r.orders) };
    });
    return { period, grain: unit, data: resultBuckets };
  }

  private requirePool(): Pool { if (!this.pool) throw new ServiceUnavailableException({ code:"DATABASE_UNAVAILABLE" }); return this.pool; }
}
function metric(value: string|number|null, previous: string|number|null): Metric {
  if (value === null || previous === null) return { value, previous, changePercent:null, changeReason:null };
  const current=BigInt(value), prior=BigInt(previous);
  if (prior === 0n) return { value, previous, changePercent:null, changeReason:"zero_baseline" };
  const scale=1_000_000_000_000n;
  const change=((current-prior)*100n*scale)/(prior<0n?-prior:prior);
  return { value, previous, changePercent:Number(change)/Number(scale), changeReason:null };
}
