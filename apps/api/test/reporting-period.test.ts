import test from "node:test";
import assert from "node:assert/strict";
import { parseReportingPeriod } from "../src/analytics/reporting-period.js";

test("reporting periods use Lagos boundaries and Monday weeks independent of host timezone",()=>{
  const today=parseReportingPeriod(new URLSearchParams("period=today"),new Date("2026-03-20T11:00:00.000Z"));
  assert.equal(today.from,"2026-03-19T23:00:00.000Z");
  assert.equal(today.to,"2026-03-20T11:00:00.000Z");
  const week=parseReportingPeriod(new URLSearchParams("period=this_week"),new Date("2026-03-20T11:00:00.000Z"));
  assert.equal(week.from,"2026-03-15T23:00:00.000Z");
  assert.equal(Date.parse(week.comparison.to)-Date.parse(week.comparison.from),Date.parse(week.to)-Date.parse(week.from));
});

test("custom dates are inclusive Lagos calendar dates and shorter-month comparisons clamp",()=>{
  const custom=parseReportingPeriod(new URLSearchParams("from=2024-02-28&to=2024-02-29"),new Date("2024-03-01T12:00:00Z"));
  assert.equal(custom.from,"2024-02-27T23:00:00.000Z");
  assert.equal(custom.to,"2024-02-29T23:00:00.000Z");
  const month=parseReportingPeriod(new URLSearchParams("period=this_month"),new Date("2026-03-31T11:00:00.000Z"));
  assert.equal(month.comparison.to,"2026-02-28T11:00:00.000Z");
  assert.equal(month.comparison.from,"2026-01-28T23:00:00.000Z");
});

test("rejects malformed, duplicate, conflicting and overlong filters",()=>{
  for(const query of ["from=2026-02-30&to=2026-03-01","period=today&period=this_week","period=today&from=2026-01-01&to=2026-01-02","from=2024-01-01&to=2025-01-01","period=unknown"]) assert.throws(()=>parseReportingPeriod(new URLSearchParams(query)));
});
