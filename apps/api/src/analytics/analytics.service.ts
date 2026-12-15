import { Inject, Injectable, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { DATABASE, type Database } from "../database/database.module.js";
import { DATABASE_POOL } from "../database/readiness.js";
import { OperationsAnalyticsService } from "./queries/operations-analytics.service.js";
import { queryInventoryAnalytics } from "./queries/inventory-analytics.js";
import { FinancialAnalyticsService } from "./queries/financial-analytics.js";
import { parseReportingPeriod } from "./reporting-period.js";
import type { Pool } from "pg";

@Injectable()
export class AnalyticsService {
  constructor(@Inject(DATABASE) private readonly database: Database|undefined, @Inject(DATABASE_POOL) private readonly pool: Pool|undefined, @Inject(FinancialAnalyticsService) private readonly financial: FinancialAnalyticsService, @Inject(OperationsAnalyticsService) private readonly operations: OperationsAnalyticsService) {}
  async overview(query: URLSearchParams) {
    const asOf = new Date(); const period = parseReportingPeriod(query,asOf);
    const client = await this.requirePool().connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const financial = await this.financial.overview(period,client);
      const operations = await this.operations.getCurrentOperations(asOf,client);
      await client.query("COMMIT");
      return { asOf:asOf.toISOString(), ...financial, operations };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* Preserve the query or commit error. */ }
      throw error;
    } finally {
      client.release();
    }
  }
  async trends(query: URLSearchParams) {
    const allowed = new Set(["period","from","to","grain"]);
    if ([...query.keys()].some((key,index,keys)=>!allowed.has(key)||query.getAll(key).length!==1||keys.indexOf(key)!==index)) throw new UnprocessableEntityException({code:"VALIDATION_FAILED"});
    const grain = query.get("grain"); if (grain && !["day","week","month"].includes(grain)) throw new UnprocessableEntityException({code:"VALIDATION_FAILED"});
    const asOf = new Date();
    const period = parseReportingPeriod(new URLSearchParams([...query].filter(([k])=>k!=="grain")),asOf);
    try { return { asOf:asOf.toISOString(), ...(await this.financial.trends(period,grain as "day"|"week"|"month"|undefined)) }; }
    catch(error) { if(error instanceof RangeError) throw new UnprocessableEntityException({code:"VALIDATION_FAILED"}); throw error; }
  }
  async inventory(query: URLSearchParams) { only(query,["limit"]); const limit = boundedLimit(query.get("limit")); if(!this.database) throw new Error("DATABASE_UNAVAILABLE"); const asOf=new Date(); return queryInventoryAnalytics(this.database,{limit,asOf}); }
  async recentOrders(query: URLSearchParams) { only(query,["limit"]); return this.operations.getRecentOrders(boundedLimit(query.get("limit")),new Date()); }
  private requirePool(): Pool { if(!this.pool) throw new ServiceUnavailableException({code:"DATABASE_UNAVAILABLE"}); return this.pool; }
}
function only(query:URLSearchParams,allowed:string[]) { if([...query.keys()].some((key,i,keys)=>!allowed.includes(key)||query.getAll(key).length!==1||keys.indexOf(key)!==i)) throw new UnprocessableEntityException({code:"VALIDATION_FAILED"}); }
function boundedLimit(value:string|null) { if(value===null)return 10; if(!/^(?:[1-9]|10)$/.test(value))throw new UnprocessableEntityException({code:"VALIDATION_FAILED"});return Number(value); }
