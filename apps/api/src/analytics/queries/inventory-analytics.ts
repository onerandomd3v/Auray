import { sql } from "drizzle-orm";
import type { Database } from "../../database/database.module.js";
import { DEFAULT_LOW_STOCK_THRESHOLD } from "../../settings/low-stock-threshold.js";

export type InventoryAlertState = "out_of_stock" | "low_stock";

export type InventoryAlertRow = Readonly<{
  productId: string;
  variantId: string;
  productName: string;
  sku: string;
  size: string;
  color: string;
  onHand: number;
  reserved: number;
  available: number;
  state: InventoryAlertState;
}>;

export type InventoryAnalytics = Readonly<{
  asOf: string;
  lowStockThreshold: number;
  outOfStockCount: number;
  lowStockCount: number;
  alerts: readonly InventoryAlertRow[];
}>;

export type InventoryAnalyticsOptions = Readonly<{ limit?: number; asOf?: Date }>;
type QueryExecutor = Pick<Database, "execute">;
type InventoryResultRow = Record<string, unknown>;

export function inventoryAnalyticsLimit(limit: number | undefined): number {
  const result = limit ?? 10;
  if (!Number.isInteger(result) || result < 1 || result > 10) throw new RangeError("Inventory analytics limit must be an integer from 1 to 10.");
  return result;
}

/**
 * Read current inventory alerts and summary counts. The executor only needs Drizzle's `execute` method,
 * so the function can be called from AnalyticsModule services without a competing module/controller.
 */
export async function queryInventoryAnalytics(executor: QueryExecutor, options: InventoryAnalyticsOptions = {}): Promise<InventoryAnalytics> {
  const limit = inventoryAnalyticsLimit(options.limit);
  const asOf = options.asOf ?? new Date();
  if (Number.isNaN(asOf.getTime())) throw new RangeError("Inventory analytics asOf must be a valid date.");
  const asOfIso = asOf.toISOString();

  const result = await executor.execute(sql`
    with settings as (
      select coalesce((select low_stock_threshold from store_settings where id = 1), ${DEFAULT_LOW_STOCK_THRESHOLD})::integer as threshold
    ), eligible as (
      select p.id as product_id, v.id as variant_id, p.name as product_name, v.sku, v.size, v.color,
        coalesce(stock.on_hand, 0)::integer as on_hand,
        coalesce(stock.reserved, 0)::integer as reserved,
        (coalesce(stock.on_hand, 0) - coalesce(stock.reserved, 0))::integer as available,
        settings.threshold
      from products p
      join product_variants v on v.product_id = p.id and v.is_active = true
      left join variant_stock stock on stock.variant_id = v.id
      cross join settings
      where p.status = 'published'
        and p.deletion_state = 'active'
        and p.archived_at is null
        and p.published_at is not null
    ), classified as (
      select eligible.*,
        case when available = 0 then 'out_of_stock' else 'low_stock' end as state
      from eligible
      where available = 0 or (available > 0 and available <= threshold)
    ), totals as (
      select
        coalesce(max(threshold), (select threshold from settings))::integer as threshold,
        count(*) filter (where state = 'out_of_stock')::integer as out_of_stock_count,
        count(*) filter (where state = 'low_stock')::integer as low_stock_count
      from classified
    ), bounded_alerts as (
      select * from classified
      order by available asc, product_id asc, variant_id asc
      limit ${limit}
    )
    select totals.threshold as "lowStockThreshold",
      totals.out_of_stock_count as "outOfStockCount",
      totals.low_stock_count as "lowStockCount",
      bounded_alerts.product_id as "productId",
      bounded_alerts.variant_id as "variantId",
      bounded_alerts.product_name as "productName",
      bounded_alerts.sku,
      bounded_alerts.size,
      bounded_alerts.color,
      bounded_alerts.on_hand as "onHand",
      bounded_alerts.reserved,
      bounded_alerts.available,
      bounded_alerts.state
    from totals left join bounded_alerts on true
    order by bounded_alerts.available asc nulls last, bounded_alerts.product_id asc, bounded_alerts.variant_id asc
  `);

  const rows = result.rows as InventoryResultRow[];
  const summary = rows[0];
  const alerts = rows.filter((row) => row.variantId !== null && row.variantId !== undefined).map((row): InventoryAlertRow => ({
    productId: String(row.productId),
    variantId: String(row.variantId),
    productName: String(row.productName),
    sku: String(row.sku),
    size: String(row.size),
    color: String(row.color),
    onHand: Number(row.onHand),
    reserved: Number(row.reserved),
    available: Number(row.available),
    state: row.state as InventoryAlertState,
  }));

  return {
    asOf: asOfIso,
    lowStockThreshold: Number(summary?.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD),
    outOfStockCount: Number(summary?.outOfStockCount ?? 0),
    lowStockCount: Number(summary?.lowStockCount ?? 0),
    alerts,
  };
}

/** Alias for an explicit service-style integration seam. */
export const getInventoryAnalytics = queryInventoryAnalytics;
