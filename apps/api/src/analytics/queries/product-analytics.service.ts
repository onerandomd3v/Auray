import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { DATABASE_POOL } from "../../database/readiness.js";
import { financialFactsSql } from "../../reporting/financial-facts.js";

export type ProductAnalyticsQueryable = Pick<Pool | PoolClient, "query">;
export type ProductAnalyticsPeriod = Readonly<{ from: string; to: string }>;
export type ProductRankingSort = "revenue" | "units";
export type ProductRankingOptions = Readonly<{ sort: ProductRankingSort; limit: number }>;
export type ProductRanking = Readonly<{
  productId: string;
  variantId: string;
  productName: string;
  variantName: string;
  sku: string;
  size: string;
  color: string;
  grossSalesKobo: string;
  purchasedUnits: number;
}>;
export type ProductRankingResult = Readonly<{
  sort: ProductRankingSort;
  data: readonly ProductRanking[];
}>;

type RankingRow = {
  product_id: string;
  variant_id: string;
  product_name: string;
  sku: string;
  size: string;
  color: string;
  gross_sales_kobo: string;
  purchased_units: string;
};

@Injectable()
export class ProductAnalyticsService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async getTopProducts(
    period: ProductAnalyticsPeriod,
    options: ProductRankingOptions,
    queryable?: ProductAnalyticsQueryable,
  ): Promise<ProductRankingResult> {
    validateOptions(options);
    const executor = queryable ?? this.requirePool();
    const orderBy = options.sort === "revenue"
      ? "t.gross_sales_kobo::numeric desc,t.purchased_units::numeric desc"
      : "t.purchased_units::numeric desc,t.gross_sales_kobo::numeric desc";
    const result = await executor.query<RankingRow>(`
      with facts as (${financialFactsSql}),
      eligible_orders as (
        select f."orderId" as order_id,min(f."capturedAt") as captured_at
          from facts f
         where f."factType"='capture' and f."capturedAt">=$1::timestamptz and f."capturedAt"<$2::timestamptz
         group by f."orderId"
      ), eligible_items as (
        select eo.captured_at,oi.id as item_id,oi.product_id,oi.variant_id,
               oi.product_name_snapshot,oi.sku_snapshot,oi.size_snapshot,oi.color_snapshot,
               oi.line_total_kobo,oi.quantity
          from eligible_orders eo join order_items oi on oi.order_id=eo.order_id
      ), totals as (
        select product_id,variant_id,
               sum(line_total_kobo::numeric)::text as gross_sales_kobo,
               sum(quantity::bigint)::text as purchased_units
          from eligible_items group by product_id,variant_id
      ), labels as (
        select distinct on(product_id,variant_id) product_id,variant_id,
               product_name_snapshot as product_name,sku_snapshot as sku,
               size_snapshot as size,color_snapshot as color
          from eligible_items
         order by product_id,variant_id,captured_at desc,item_id desc
      )
      select t.product_id,t.variant_id,l.product_name,l.sku,l.size,l.color,
             t.gross_sales_kobo,t.purchased_units
        from totals t join labels l using(product_id,variant_id)
       order by ${orderBy},t.product_id asc,t.variant_id asc
       limit $3`, [period.from, period.to, options.limit]);

    return {
      sort: options.sort,
      data: result.rows.map((row) => ({
        productId: row.product_id,
        variantId: row.variant_id,
        productName: row.product_name,
        variantName: variantName(row.size, row.color),
        sku: row.sku,
        size: row.size,
        color: row.color,
        grossSalesKobo: safeKobo(row.gross_sales_kobo),
        purchasedUnits: safeCount(row.purchased_units),
      })),
    };
  }

  private requirePool(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }
}

function validateOptions(options: ProductRankingOptions): void {
  if ((options.sort !== "revenue" && options.sort !== "units") || !Number.isInteger(options.limit) || options.limit < 1 || options.limit > 10) {
    throw new BadRequestException({ code: "VALIDATION_FAILED" });
  }
}

function variantName(size: string, color: string): string {
  return [size.trim(), color.trim()].filter(Boolean).join(" / ");
}

function safeKobo(value: string): string {
  if (!/^(0|[1-9]\d*)$/.test(value)) throw invalidData();
  return BigInt(value).toString();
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
