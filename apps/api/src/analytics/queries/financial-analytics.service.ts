import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { DATABASE_POOL } from "../../database/readiness.js";
import { financialFactsSql } from "../../reporting/financial-facts.js";
import { reportingBuckets, type ReportingPeriod, type TrendGrain } from "../reporting-period.js";
import type { Pool } from "pg";
import type { AnalyticsQueryable } from "./operations-analytics.service.js";

type SummaryRow = { gross: string; refunds: string; paidOrders: string; previousGross: string; previousRefunds: string; previousPaidOrders: string };
type TrendRow = { bucketIndex: number; gross: string; refunds: string; paidOrders: string };

export type FinancialTotals = Readonly<{ grossSalesKobo: string; confirmedRefundsKobo: string; netRevenueKobo: string; paidOrders: number }>;
export type FinancialTrendBucket = Readonly<{
  label: string; from: string; to: string; grossSalesKobo: string; confirmedRefundsKobo: string; netRevenueKobo: string; paidOrders: number;
}>;

@Injectable()
export class FinancialAnalyticsService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async getOverview(period: ReportingPeriod, queryable: AnalyticsQueryable = this.requirePool()) {
    const result = await queryable.query<SummaryRow>(`
      with facts as (${financialFactsSql}),
      selected_facts as (
        select * from facts f where
          (f."factType"='capture' and ((f."capturedAt">=$1 and f."capturedAt"<$2) or (f."capturedAt">=$3 and f."capturedAt"<$4))) or
          (f."factType"='confirmed_refund' and ((f."refundConfirmedAt">=$1 and f."refundConfirmedAt"<$2) or (f."refundConfirmedAt">=$3 and f."refundConfirmedAt"<$4)))
      )
      select coalesce(sum(f."capturedPrincipalKobo"::numeric) filter(where f."factType"='capture' and f."capturedAt">=$1 and f."capturedAt"<$2),0)::text as gross,
             coalesce(sum(f."refundedAmountKobo"::numeric) filter(where f."factType"='confirmed_refund' and f."refundConfirmedAt">=$1 and f."refundConfirmedAt"<$2),0)::text as refunds,
             count(distinct f."orderId") filter(where f."factType"='capture' and f."capturedAt">=$1 and f."capturedAt"<$2)::text as "paidOrders",
             coalesce(sum(f."capturedPrincipalKobo"::numeric) filter(where f."factType"='capture' and f."capturedAt">=$3 and f."capturedAt"<$4),0)::text as "previousGross",
             coalesce(sum(f."refundedAmountKobo"::numeric) filter(where f."factType"='confirmed_refund' and f."refundConfirmedAt">=$3 and f."refundConfirmedAt"<$4),0)::text as "previousRefunds",
             count(distinct f."orderId") filter(where f."factType"='capture' and f."capturedAt">=$3 and f."capturedAt"<$4)::text as "previousPaidOrders"
        from selected_facts f`,
      [period.from, period.to, period.comparison.from, period.comparison.to]);
    const row = result.rows[0];
    if (!row) throw invalidData();
    const current = totals(row.gross, row.refunds, row.paidOrders);
    const previous = totals(row.previousGross, row.previousRefunds, row.previousPaidOrders);
    return { current, previous };
  }

  async getTrends(period: ReportingPeriod, grain: TrendGrain, queryable: AnalyticsQueryable = this.requirePool()) {
    const buckets = reportingBuckets(period, grain);
    const descriptor = JSON.stringify(buckets.map((bucket, bucketIndex) => ({ bucketIndex, from: bucket.from.toISOString(), to: bucket.to.toISOString() })));
    const result = await queryable.query<TrendRow>(`
      with facts as (${financialFactsSql}), buckets as (
        select b."bucketIndex",b."from"::timestamptz as bucket_from,b."to"::timestamptz as bucket_to
          from jsonb_to_recordset($1::jsonb) as b("bucketIndex" integer,"from" text,"to" text)
      )
      select b."bucketIndex" as "bucketIndex",
             coalesce(sum(f."capturedPrincipalKobo"::numeric) filter(where f."factType"='capture'),0)::text as gross,
             coalesce(sum(f."refundedAmountKobo"::numeric) filter(where f."factType"='confirmed_refund'),0)::text as refunds,
             count(distinct f."orderId") filter(where f."factType"='capture')::text as "paidOrders"
        from buckets b left join facts f on
          (f."factType"='capture' and f."capturedAt">=b.bucket_from and f."capturedAt"<b.bucket_to) or
          (f."factType"='confirmed_refund' and f."refundConfirmedAt">=b.bucket_from and f."refundConfirmedAt"<b.bucket_to)
       group by b."bucketIndex" order by b."bucketIndex"`, [descriptor]);
    const rows = new Map(result.rows.map((row) => [row.bucketIndex, row]));
    return buckets.map((bucket, index) => {
      const row = rows.get(index);
      if (!row) throw invalidData();
      const current = totals(row.gross, row.refunds, row.paidOrders);
      return { label: bucket.label, from: bucket.from.toISOString(), to: bucket.to.toISOString(),
        grossSalesKobo: current.grossSalesKobo, confirmedRefundsKobo: current.confirmedRefundsKobo,
        netRevenueKobo: current.netRevenueKobo, paidOrders: current.paidOrders } satisfies FinancialTrendBucket;
    });
  }

  private requirePool(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }
}

function totals(grossValue: string, refundsValue: string, countValue: string): FinancialTotals {
  if (!/^-?\d+$/.test(grossValue) || !/^\d+$/.test(refundsValue) || !/^\d+$/.test(countValue)) throw invalidData();
  const gross = BigInt(grossValue); const refunds = BigInt(refundsValue); const count = BigInt(countValue);
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) throw invalidData();
  return { grossSalesKobo: gross.toString(), confirmedRefundsKobo: refunds.toString(), netRevenueKobo: (gross - refunds).toString(), paidOrders: Number(count) };
}
function invalidData(): ServiceUnavailableException { return new ServiceUnavailableException({ code: "ANALYTICS_DATA_INVALID" }); }

export function percentageChange(current: string | number, previous: string | number): number | null {
  if (typeof current === "string" && typeof previous === "string" && /^-?\d+$/.test(current) && /^-?\d+$/.test(previous)) {
    const currentExact = BigInt(current);
    const previousExact = BigInt(previous);
    if (previousExact === 0n) return null;
    const percentNumerator = (currentExact - previousExact) * 100n;
    const percentDenominator = previousExact < 0n ? -previousExact : previousExact;
    const result = exactRatioToNumber(percentNumerator, percentDenominator);
    return Number.isFinite(result) ? result : null;
  }
  const previousNumber = typeof previous === "number" ? previous : Number.NaN;
  const currentNumber = typeof current === "number" ? current : Number.NaN;
  if (!Number.isFinite(currentNumber) || !Number.isFinite(previousNumber) || previousNumber === 0) return null;
  return ((currentNumber - previousNumber) / Math.abs(previousNumber)) * 100;
}

/** Convert the exact integer ratio to a decimal with ample significant digits before JS rounds it to a Number. */
function exactRatioToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  const negative = numerator < 0n;
  const absoluteNumerator = negative ? -numerator : numerator;
  const numeratorDigits = absoluteNumerator.toString().length;
  const denominatorDigits = denominator.toString().length;
  let exponent = numeratorDigits - denominatorDigits;
  if (exponent >= 0) {
    if (absoluteNumerator < denominator * (10n ** BigInt(exponent))) exponent -= 1;
  } else if (absoluteNumerator * (10n ** BigInt(-exponent)) < denominator) exponent -= 1;

  const precision = 100;
  const shift = precision - 1 - exponent;
  const scaledNumerator = shift >= 0 ? absoluteNumerator * (10n ** BigInt(shift)) : absoluteNumerator;
  const scaledDenominator = shift < 0 ? denominator * (10n ** BigInt(-shift)) : denominator;
  const digits = (scaledNumerator / scaledDenominator).toString().padStart(precision, "0");
  return Number(`${negative ? "-" : ""}${digits[0]}.${digits.slice(1)}e${exponent}`);
}

export function grossAovKobo(grossKobo: string, paidOrders: number): string | null {
  if (!/^-?\d+$/.test(grossKobo) || !Number.isSafeInteger(paidOrders) || paidOrders < 0) throw invalidData();
  if (paidOrders === 0) return null;
  const gross = BigInt(grossKobo); const count = BigInt(paidOrders);
  const absoluteRounded = (gross < 0n ? -gross : gross) / count + (((gross < 0n ? -gross : gross) % count) * 2n >= count ? 1n : 0n);
  return (gross < 0n ? -absoluteRounded : absoluteRounded).toString();
}

export type MetricResult<Value extends string | number | null> = Readonly<{ value: Value; previous: Value; changePercent: number | null; changeReason: string | null }>;
export function metric<Value extends string | number | null>(value: Value, previous: Value, reason?: string): MetricResult<Value> {
  if (value === null || previous === null) return { value, previous, changePercent: null, changeReason: reason ?? "zero_baseline" };
  const changePercent = percentageChange(value, previous);
  return { value, previous, changePercent, changeReason: changePercent === null ? "zero_baseline" : null };
}
