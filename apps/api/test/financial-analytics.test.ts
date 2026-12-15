import test from "node:test";
import assert from "node:assert/strict";
import { FinancialAnalyticsService } from "../src/analytics/queries/financial-analytics.js";
import type { ReportingPeriod } from "../src/analytics/reporting-period.js";

const period:ReportingPeriod={key:"custom",timezone:"Africa/Lagos",from:"2026-01-01T00:00:00.000Z",to:"2026-01-03T00:00:00.000Z",complete:true,comparison:{from:"2025-12-30T00:00:00.000Z",to:"2026-01-01T00:00:00.000Z"}};
test("financial overview uses exact kobo AOV half-up rounding and signed net change",async()=>{
  const replies=[{gross:"5",refunds:"8",orders:"2"},{gross:"3",refunds:"0",orders:"1"}];
  const pool={query:async()=>({rows:[replies.shift()]})};
  const service=new FinancialAnalyticsService(pool as never);
  const result=await service.overview(period);
  assert.equal(result.metrics.grossAverageOrderValueKobo.value,"3");
  assert.equal(result.metrics.netProductRevenueKobo.value,"-3");
  assert.equal(result.metrics.netProductRevenueKobo.previous,"3");
  assert.equal(result.metrics.netProductRevenueKobo.changePercent,-200);
});

test("financial overview distinguishes zero baselines and missing AOV denominator",async()=>{
  const replies=[{gross:"0",refunds:"9",orders:"0"},{gross:"0",refunds:"0",orders:"0"}];
  const service=new FinancialAnalyticsService({query:async()=>({rows:[replies.shift()]})} as never);
  const {metrics}=await service.overview(period);
  assert.equal(metrics.grossAverageOrderValueKobo.value,null);
  assert.equal(metrics.grossAverageOrderValueKobo.changeReason,null);
  assert.equal(metrics.confirmedRefundsKobo.changePercent,null);
  assert.equal(metrics.confirmedRefundsKobo.changeReason,"zero_baseline");
});
