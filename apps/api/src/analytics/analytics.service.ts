import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { DATABASE, type Database } from "../database/database.module.js";
import { DATABASE_POOL } from "../database/readiness.js";
import type { Pool } from "pg";
import { FinancialAnalyticsService, grossAovKobo, metric } from "./queries/financial-analytics.service.js";
import { OperationsAnalyticsService } from "./queries/operations-analytics.service.js";
import { CustomerAnalyticsService, type CustomerAnalyticsPeriod } from "./queries/customer-analytics.service.js";
import { ProductAnalyticsService, type ProductRankingSort } from "./queries/product-analytics.service.js";
import { queryInventoryAnalytics } from "./queries/inventory-analytics.js";
import { periodMetadata, reportingBuckets, resolveTrendGrain, type ReportingPeriod } from "./reporting-period.js";
import type { InventoryAnalyticsDto, OverviewAnalyticsDto, ProductsAnalyticsDto, RecentOrdersAnalyticsDto, TrendsAnalyticsDto } from "./analytics.dto.js";

@Injectable()
export class AnalyticsService {
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool | undefined,
    @Inject(DATABASE) private readonly database: Database | undefined,
    @Inject(FinancialAnalyticsService) private readonly financial: FinancialAnalyticsService,
    @Inject(OperationsAnalyticsService) private readonly operations: OperationsAnalyticsService,
    @Inject(CustomerAnalyticsService) private readonly customers: CustomerAnalyticsService,
    @Inject(ProductAnalyticsService) private readonly products: ProductAnalyticsService,
  ) {}

  async getOverview(period: ReportingPeriod, asOf: Date, includeCustomers = true): Promise<OverviewAnalyticsDto> {
    const pool = this.requirePool();
    const client = await pool.connect();
    let released = false;
    try {
      await client.query("begin isolation level repeatable read read only");
      const [finance, operations] = await Promise.all([
        this.financial.getOverview(period, client),
        this.operations.getCurrentOperations(asOf, client),
      ]);
      const customers = includeCustomers ? await this.customers.getPeriodCustomers(customerPeriod(period), client) : null;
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
        customers: customers ? mapCustomerMetrics(customers) : { state: "not_authorized" },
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

  async getTrends(period: ReportingPeriod, requestedGrain: unknown, asOf: Date, includeCustomers = true): Promise<TrendsAnalyticsDto> {
    const grain = resolveTrendGrain(period, requestedGrain);
    const buckets = reportingBuckets(period, grain);
    const customerBuckets = buckets.map(({ label, from, to }) => ({ label, from: from.toISOString(), to: to.toISOString() }));
    const [financialBuckets, customers] = await Promise.all([
      this.financial.getTrends(period, grain),
      includeCustomers ? this.customers.getCustomerTrends(customerBuckets) : Promise.resolve({ state: "not_authorized" as const }),
    ]);
    return { asOf: asOf.toISOString(), ...periodMetadata(period), grain, buckets: financialBuckets, customers };
  }

  async getProducts(period: ReportingPeriod, sort: ProductRankingSort, limit: number, asOf: Date): Promise<ProductsAnalyticsDto> {
    const result = await this.products.getTopProducts({ from: period.from.toISOString(), to: period.to.toISOString() }, { sort, limit });
    return { asOf: asOf.toISOString(), ...periodMetadata(period), sort: result.sort, data: result.data };
  }

  async getInventory(limit: number, asOf: Date): Promise<InventoryAnalyticsDto> {
    if (!this.database) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return queryInventoryAnalytics(this.database, { limit, asOf });
  }

  async getRecentOrders(limit: number, asOf: Date, includeCustomerName = true): Promise<RecentOrdersAnalyticsDto> {
    return this.operations.getRecentOrders(limit, asOf, undefined, includeCustomerName);
  }

  private requirePool(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }
}

function customerPeriod(period: ReportingPeriod): CustomerAnalyticsPeriod {
  return {
    from: period.from.toISOString(),
    to: period.to.toISOString(),
    comparison: { from: period.comparison.from.toISOString(), to: period.comparison.to.toISOString() },
  };
}

function mapCustomerMetrics(result: Awaited<ReturnType<CustomerAnalyticsService["getPeriodCustomers"]>>) {
  if (result.state === "unavailable") return result;
  return {
    state: "available" as const,
    purchasingCustomers: metric(result.current.purchasingCustomers, result.previous.purchasingCustomers),
    firstTimeCustomers: metric(result.current.firstTimeCustomers, result.previous.firstTimeCustomers),
    returningCustomers: metric(result.current.returningCustomers, result.previous.returningCustomers),
    unlinkedPaidOrders: metric(result.current.unlinkedPaidOrders, result.previous.unlinkedPaidOrders),
  };
}
