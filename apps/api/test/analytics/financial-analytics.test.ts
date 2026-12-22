import assert from "node:assert/strict";
import test from "node:test";
import { FinancialAnalyticsService, grossAovKobo, metric } from "../../src/analytics/queries/financial-analytics.service.js";
import { parseReportingPeriod } from "../../src/analytics/reporting-period.js";
import { financialFactsSql } from "../../src/reporting/financial-facts.js";
import type { Pool } from "pg";

const asOf = new Date("2026-12-16T12:00:00.000Z");
const reportPeriod = parseReportingPeriod({ from: "2026-12-01", to: "2026-12-15" }, asOf);

test("financial summary consumes shared financial facts and attributes captures and refunds by their own times", async () => {
  let sql = ""; let values: unknown[] = [];
  const pool = { async query(text: string, params: unknown[]) {
    sql = text; values = params;
    return { rows: [{ gross: "10001", refunds: "13000", paidOrders: "2", previousGross: "5000", previousRefunds: "0", previousPaidOrders: "1" }] };
  } } as unknown as Pool;
  const summary = await new FinancialAnalyticsService(pool).getOverview(reportPeriod);
  assert.ok(sql.includes(financialFactsSql));
  assert.match(sql, /"capturedAt">=\$1 and f\."capturedAt"<\$2/);
  assert.match(sql, /"refundConfirmedAt">=\$1 and f\."refundConfirmedAt"<\$2/);
  assert.deepEqual(values, [reportPeriod.from, reportPeriod.to, reportPeriod.comparison.from, reportPeriod.comparison.to]);
  assert.deepEqual(summary.current, { grossSalesKobo: "10001", confirmedRefundsKobo: "13000", netRevenueKobo: "-2999", paidOrders: 2 });
  assert.deepEqual(summary.previous, { grossSalesKobo: "5000", confirmedRefundsKobo: "0", netRevenueKobo: "5000", paidOrders: 1 });
});

test("trend query zero-fills bucket rows and aggregates facts before counts can fan out", async () => {
  let sql = ""; let buckets: Array<{ bucketIndex: number; from: string; to: string }> = [];
  const pool = { async query(text: string, params: unknown[]) {
    sql = text; buckets = JSON.parse(String(params[0])) as typeof buckets;
    return { rows: buckets.map((bucket) => ({ bucketIndex: bucket.bucketIndex, gross: bucket.bucketIndex === 0 ? "2501" : "0", refunds: bucket.bucketIndex === 1 ? "3000" : "0", paidOrders: bucket.bucketIndex === 0 ? "1" : "0" })) };
  } } as unknown as Pool;
  const result = await new FinancialAnalyticsService(pool).getTrends(reportPeriod, "day");
  assert.ok(sql.includes(financialFactsSql));
  assert.match(sql, /count\(distinct f\."orderId"\)/);
  assert.match(sql, /left join facts f on/);
  assert.match(sql, /group by b\."bucketIndex"/);
  assert.equal(result.length, 15);
  assert.equal(result[0]?.grossSalesKobo, "2501");
  assert.equal(result[1]?.confirmedRefundsKobo, "3000");
  assert.equal(result[1]?.netRevenueKobo, "-3000");
  assert.ok(result.slice(2).every((bucket) => bucket.grossSalesKobo === "0" && bucket.paidOrders === 0));
});

test("exact AOV rounds half up, preserves large kobo integers, and returns null without paid orders", () => {
  assert.equal(grossAovKobo("5", 2), "3");
  assert.equal(grossAovKobo("9007199254740993", 1), "9007199254740993");
  assert.equal(grossAovKobo("123", 0), null);
  assert.deepEqual(metric("-150", "-100"), { value: "-150", previous: "-100", changePercent: -50, changeReason: null });
  assert.deepEqual(metric("100", "0"), { value: "100", previous: "0", changePercent: null, changeReason: "zero_baseline" });
});

test("percentage changes subtract and divide exact large monetary values before serialization", () => {
  const baseline = "9007199254740992";
  assert.equal(metric("9007199254740993", baseline).changePercent, 100 / Number(baseline));
  assert.equal(metric("9007199254740991", baseline).changePercent, -100 / Number(baseline));
  assert.equal(metric("-9007199254740993", "-9007199254740992").changePercent, -100 / Number("9007199254740992"));
  assert.equal(metric("9007199254740993", "9007199254740993").changePercent, 0);
  assert.equal(metric("9007199254740996", "9007199254740995").changePercent, 1.1102230246251562e-14);
});
