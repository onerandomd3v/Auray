import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { DATABASE, type Database } from "../database/database.module.js";
import { DATABASE_POOL } from "../database/readiness.js";
import type { Pool } from "pg";
import { FinancialAnalyticsService, grossAovKobo, metric } from "./queries/financial-analytics.service.js";
import { OperationsAnalyticsService } from "./queries/operations-analytics.service.js";
import { queryInventoryAnalytics } from "./queries/inventory-analytics.js";
import { periodMetadata, resolveTrendGrain, type ReportingPeriod } from "./reporting-period.js";
import type { InventoryAnalyticsDto, OverviewAnalyticsDto, RecentOrdersAnalyticsDto, TrendsAnalyticsDto } from "./analytics.dto.js";

@Injectable()
export class AnalyticsService {
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool | undefined,
    @Inject(DATABASE) private readonly database: Database | undefined,
    @Inject(FinancialAnalyticsService) private readonly financial: FinancialAnalyticsService,
    @Inject(OperationsAnalyticsService) private readonly operations: OperationsAnalyticsService,
  ) {}

  async getOverview(period: ReportingPeriod, asOf: Date): Promise<OverviewAnalyticsDto> {
    const pool = this.requirePool();
    const client = await pool.connect();
    let released = false;
    try {
      await client.query("begin isolation level repeatable read read only");
      const [finance, operations] = await Promise.all([
        this.financial.getOverview(period, client),
        this.operations.getCurrentOperations(asOf, client),
      ]);
      await client.query("commit");
      const currentAov = grossAovKobo(finance.current.grossSalesKobo, finance.current.paidOrders);
      const previousAov = grossAovKobo(finance.previous.grossSalesKobo, finance.previous.paidOrders);
      const currentNet = finance.current.netRevenueKobo;
      const previousNet = finance.previous.netRevenueKobo;
      return {
        asOf: asOf.toISOString(), ...periodMetadata(period),
        metrics: {
          grossSalesKobo: metric(finance.current.grossSalesKobo, finance.previous.grossSalesKobo),
          confirmedRefundsKobo: metric(finance.current.confirmedRefundsKobo, finance.previous.confirmedRefundsKobo),
          netProductRevenueKobo: metric(currentNet, previousNet),
          paidOrders: metric(finance.current.paidOrders, finance.previous.paidOrders),
          grossAverageOrderValueKobo: {
            ...metric(currentAov, previousAov, currentAov === null ? "no_eligible_orders" : undefined),
            grossSalesKobo: finance.current.grossSalesKobo,
            paidOrderCount: finance.current.paidOrders,
          },
        },
        // COD-485 owns customer cohort calculations and their independent read gate. This field is wired when that component is available.
        operations,
      };
    } catch (error) {
      try {
        await client.query("rollback");
      } catch (rollbackError) {
        const discardReason = rollbackError instanceof Error ? rollbackError : new Error("Analytics transaction rollback failed.");
        client.release(discardReason);
        released = true;
      }
      throw error;
    } finally {
      if (!released) client.release();
    }
  }

  async getTrends(period: ReportingPeriod, requestedGrain: unknown, asOf: Date): Promise<TrendsAnalyticsDto> {
    const grain = resolveTrendGrain(period, requestedGrain);
    const buckets = await this.financial.getTrends(period, grain);
    return { asOf: asOf.toISOString(), ...periodMetadata(period), grain, buckets };
  }

  async getInventory(limit: number, asOf: Date): Promise<InventoryAnalyticsDto> {
    if (!this.database) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return queryInventoryAnalytics(this.database, { limit, asOf });
  }

  async getRecentOrders(limit: number, asOf: Date): Promise<RecentOrdersAnalyticsDto> {
    return this.operations.getRecentOrders(limit, asOf);
  }

  private requirePool(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }
}
