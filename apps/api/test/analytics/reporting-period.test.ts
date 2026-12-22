import assert from "node:assert/strict";
import test from "node:test";
import { parseReportingPeriod, reportingBuckets, resolveTrendGrain } from "../../src/analytics/reporting-period.js";

function period(query: Record<string, unknown>, asOf: string) { return parseReportingPeriod(query, new Date(asOf)); }

test("Lagos today and Monday week boundaries ignore the host timezone", () => {
  const today = period({ period: "today" }, "2026-12-14T12:34:56.789Z");
  assert.equal(today.from.toISOString(), "2026-12-13T23:00:00.000Z");
  assert.equal(today.to.toISOString(), "2026-12-14T12:34:56.789Z");
  assert.equal(today.comparison.from.toISOString(), "2026-12-12T23:00:00.000Z");
  assert.equal(today.comparison.to.toISOString(), "2026-12-13T12:34:56.789Z");
  const week = period({ period: "this_week" }, "2026-12-14T12:34:56.789Z");
  assert.equal(week.from.toISOString(), "2026-12-13T23:00:00.000Z");
  assert.equal(week.comparison.to.toISOString(), "2026-12-07T12:34:56.789Z");
  assert.equal(week.comparison.to.getTime() - week.comparison.from.getTime(), week.to.getTime() - week.from.getTime());
});

test("rolling periods include today and compare with the preceding equal elapsed interval", () => {
  const selected = period({ period: "last_7_days" }, "2026-01-05T18:00:00.000Z");
  assert.equal(selected.from.toISOString(), "2025-12-29T23:00:00.000Z");
  assert.equal(selected.to.toISOString(), "2026-01-05T18:00:00.000Z");
  assert.equal(selected.comparison.to.toISOString(), selected.from.toISOString());
  assert.equal(selected.comparison.to.getTime() - selected.comparison.from.getTime(), selected.to.getTime() - selected.from.getTime());
});

test("month comparison clamps shorter months while preserving exact elapsed duration", () => {
  const ordinary = period({ period: "this_month" }, "2026-03-20T11:00:00.000Z");
  assert.equal(ordinary.from.toISOString(), "2026-02-28T23:00:00.000Z");
  assert.equal(ordinary.comparison.to.toISOString(), "2026-02-20T11:00:00.000Z");
  const clamped = period({ period: "this_month" }, "2026-03-31T11:00:00.000Z");
  assert.equal(clamped.comparison.to.toISOString(), "2026-02-28T11:00:00.000Z");
  assert.equal(clamped.comparison.from.toISOString(), "2026-01-28T23:00:00.000Z");
  assert.equal(clamped.comparison.to.getTime() - clamped.comparison.from.getTime(), clamped.to.getTime() - clamped.from.getTime());
  const leapClamped = period({ period: "this_month" }, "2024-03-31T11:00:00.000Z");
  assert.equal(leapClamped.comparison.to.toISOString(), "2024-02-29T11:00:00.000Z");
  assert.equal(leapClamped.comparison.to.getTime() - leapClamped.comparison.from.getTime(), leapClamped.to.getTime() - leapClamped.from.getTime());
});

test("custom inclusive dates validate leap days and use local midnight exclusive bounds", () => {
  const range = period({ from: "2024-02-29", to: "2024-03-01" }, "2026-12-15T12:00:00.000Z");
  assert.equal(range.from.toISOString(), "2024-02-28T23:00:00.000Z");
  assert.equal(range.to.toISOString(), "2024-03-01T23:00:00.000Z");
  assert.equal(range.complete, true);
  assert.equal(range.calendarDays, 2);
  for (const invalid of [
    { from: "2023-02-29", to: "2023-03-01" }, { from: "2024-03-02", to: "2024-03-01" },
    { from: "2024-01-01", to: "2025-01-01" }, { period: "unknown" },
    { from: "2026-12-16", to: "2026-12-16" },
    { period: "today", from: "2024-01-01", to: "2024-01-02" }, { from: "2024-01-01" },
  ]) assert.throws(() => parseReportingPeriod(invalid, new Date("2026-12-15T12:00:00.000Z")));
});

test("custom ranges may include today but stay incomplete until the exclusive Lagos midnight", () => {
  const ongoing = period({ from: "2026-12-01", to: "2026-12-15" }, "2026-12-15T12:00:00.000Z");
  assert.equal(ongoing.from.toISOString(), "2026-11-30T23:00:00.000Z");
  assert.equal(ongoing.to.toISOString(), "2026-12-15T23:00:00.000Z");
  assert.equal(ongoing.complete, false);
  assert.equal(ongoing.calendarDays, 15);
  assert.equal(ongoing.comparison.to.toISOString(), ongoing.from.toISOString());
  assert.equal(ongoing.comparison.from.toISOString(), "2026-11-15T23:00:00.000Z");
  assert.equal(ongoing.comparison.to.getTime() - ongoing.comparison.from.getTime(), ongoing.to.getTime() - ongoing.from.getTime());

  const closed = period({ from: "2026-12-01", to: "2026-12-15" }, "2026-12-15T23:00:00.000Z");
  assert.equal(closed.to.toISOString(), "2026-12-15T23:00:00.000Z");
  assert.equal(closed.complete, true);
});

test("midnight Lagos presets keep valid incomplete metadata and produce no zero-duration buckets", () => {
  const cases = [
    { period: "today", asOf: "2026-12-14T23:00:00.000Z", start: "2026-12-14T23:00:00.000Z" },
    { period: "this_week", asOf: "2026-12-13T23:00:00.000Z", start: "2026-12-13T23:00:00.000Z" },
    { period: "this_month", asOf: "2026-11-30T23:00:00.000Z", start: "2026-11-30T23:00:00.000Z" },
  ];
  for (const item of cases) {
    const selected = period({ period: item.period }, item.asOf);
    assert.equal(selected.from.toISOString(), item.start);
    assert.equal(selected.to.toISOString(), item.asOf);
    assert.equal(selected.complete, false);
    assert.equal(selected.calendarDays, 1);
    assert.equal(selected.comparison.from.toISOString(), selected.comparison.to.toISOString());
    assert.deepEqual(reportingBuckets(selected, resolveTrendGrain(selected)), []);
  }
});

test("default bucket grains and partial calendar buckets are ordered and bounded", () => {
  const month = period({ period: "this_month" }, "2026-03-20T11:00:00.000Z");
  const days = reportingBuckets(month, resolveTrendGrain(month));
  assert.equal(days.length, 20);
  assert.equal(days[0]?.label, "2026-03-01");
  assert.equal(days[0]?.from.toISOString(), month.from.toISOString());
  assert.equal(days.at(-1)?.to.toISOString(), month.to.toISOString());
  assert.equal(resolveTrendGrain(period({ from: "2026-01-01", to: "2026-04-04" }, "2026-12-15T12:00:00Z")), "week");
  assert.equal(resolveTrendGrain(month, "week"), "week");
  const longRange = period({ from: "2026-01-01", to: "2026-03-20" }, "2026-12-15T12:00:00Z");
  assert.throws(() => resolveTrendGrain(longRange, "day"));
});
