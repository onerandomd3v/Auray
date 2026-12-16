import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { DATABASE_POOL } from "../../database/readiness.js";
import { fulfilmentEligibilityCtesSql } from "../../commerce/fulfilment-eligibility.sql.js";
import { adminOrderPaymentStateSql } from "../../commerce/order-payment-state.sql.js";
import type { Pool, PoolClient } from "pg";

export type AnalyticsQueryable = Pick<Pool | PoolClient, "query">;

export const RECENT_ORDERS_DEFAULT_LIMIT = 10;
export const RECENT_ORDERS_MIN_LIMIT = 1;
export const RECENT_ORDERS_MAX_LIMIT = 10;

export type OperationsCounts = Readonly<{
  unfulfilled: number;
  processing: number;
  dispatched: number;
  delivered: number;
  returned: number;
  cancelled: number;
  pendingPayments: number;
  failedPayments: number;
  pendingRefunds: number;
  paymentReviewOrders: number;
}>;

export type RecentOrder = Readonly<{
  orderReference: string;
  createdAt: string;
  customerName: string;
  productTotalKobo: string;
  orderStatus: string;
  paymentStatus: string;
  fulfilmentStatus: string;
}>;

type CountRow = Record<keyof OperationsCounts, string | number>;
type RecentOrderRow = {
  orderReference: unknown;
  createdAt: unknown;
  customerName: unknown;
  productTotalKobo: unknown;
  orderStatus: unknown;
  paymentStatus: unknown;
  fulfilmentStatus: unknown;
};

/**
 * Query/service seam for COD-483's analytics composition. Both methods return
 * ready-to-embed response data with shared asOf metadata and do not accept a
 * reporting period: these are current operational snapshots.
 */
@Injectable()
export class OperationsAnalyticsService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async getCurrentOperations(asOf: Date = new Date(), queryable: AnalyticsQueryable = this.requirePool()): Promise<{ asOf: string } & OperationsCounts> {
    const asOfIso = formatAsOf(asOf);
    const result = await queryable.query<CountRow>(`
      with ${fulfilmentEligibilityCtesSql}
      select
        (select count(*)::text from fulfilment_eligible where fulfilment_status='unfulfilled') as unfulfilled,
        (select count(*)::text from fulfilment_eligible where fulfilment_status='processing') as processing,
        (select count(*)::text from fulfilment_eligible where fulfilment_status='dispatched') as dispatched,
        (select count(*)::text from fulfilment_eligible where fulfilment_status='delivered') as delivered,
        (select count(*)::text from fulfilment_eligible where fulfilment_status='returned') as returned,
        (select count(*)::text from orders where order_status='cancelled') as cancelled,
        (select count(*)::text from orders o left join payment_state ps on ps.order_id=o.id where coalesce(ps.status,'pending')='pending') as "pendingPayments",
        (select count(*)::text from orders o left join payment_state ps on ps.order_id=o.id where coalesce(ps.status,'pending')='failed') as "failedPayments",
        (select count(distinct rr.id)::text from refund_requests rr
          where rr.status in ('requested','pending','ambiguous') or exists(
            select 1 from refund_attempts ra where ra.refund_request_id=rr.id and ra.status in ('requested','pending','ambiguous'))
        ) as "pendingRefunds",
        (select count(*)::text from orders o where exists(
          select 1 from payment_attempts pa where pa.order_id=o.id and pa.status in ('disputed','underpaid','on_hold'))
        ) as "paymentReviewOrders"`);
    const row = result.rows[0];
    if (!row) throw new ServiceUnavailableException({ code: "ANALYTICS_DATA_INVALID" });
    return {
      asOf: asOfIso,
      unfulfilled: parseCount(row.unfulfilled), processing: parseCount(row.processing),
      dispatched: parseCount(row.dispatched), delivered: parseCount(row.delivered),
      returned: parseCount(row.returned), cancelled: parseCount(row.cancelled),
      pendingPayments: parseCount(row.pendingPayments), failedPayments: parseCount(row.failedPayments),
      pendingRefunds: parseCount(row.pendingRefunds), paymentReviewOrders: parseCount(row.paymentReviewOrders),
    };
  }

  async getRecentOrders(limit: number = RECENT_ORDERS_DEFAULT_LIMIT, asOf: Date = new Date(), queryable: AnalyticsQueryable = this.requirePool(), includeCustomerName = true): Promise<{ asOf: string; data: RecentOrder[] }> {
    if (!Number.isInteger(limit) || limit < RECENT_ORDERS_MIN_LIMIT || limit > RECENT_ORDERS_MAX_LIMIT)
      throw new BadRequestException({ code: "VALIDATION_FAILED" });
    const asOfIso = formatAsOf(asOf);
    const result = await queryable.query<RecentOrderRow>(`
      with payment_state as (${adminOrderPaymentStateSql})
      select o.order_reference as "orderReference",o.created_at as "createdAt",
        case when $2::boolean then coalesce(nullif(btrim(o.customer_name),''),'Guest customer') else 'Customer details withheld' end as "customerName",
        o.product_total_kobo::text as "productTotalKobo",
        case o.order_status when 'pending_payment' then 'pending' when 'paid' then 'confirmed' else o.order_status end as "orderStatus",
        coalesce(ps.status,'pending') as "paymentStatus",o.fulfilment_status as "fulfilmentStatus"
      from orders o left join payment_state ps on ps.order_id=o.id
      order by o.created_at desc,o.id desc limit $1`, [limit, includeCustomerName]);
    return { asOf: asOfIso, data: result.rows.map(projectRecentOrder) };
  }

  private requirePool(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }
}

function formatAsOf(value: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new BadRequestException({ code: "VALIDATION_FAILED" });
  return value.toISOString();
}

function parseCount(value: string | number): number {
  const count = typeof value === "number" ? value : /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(count) || count < 0) throw new ServiceUnavailableException({ code: "ANALYTICS_DATA_INVALID" });
  return count;
}

function projectRecentOrder(row: RecentOrderRow): RecentOrder {
  const createdAt = row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt));
  const amount = String(row.productTotalKobo);
  if (!Number.isFinite(createdAt.getTime()) || !/^(?:0|[1-9]\d*)$/.test(amount) ||
      typeof row.orderReference !== "string" || typeof row.customerName !== "string" ||
      typeof row.orderStatus !== "string" || typeof row.paymentStatus !== "string" || typeof row.fulfilmentStatus !== "string")
    throw new ServiceUnavailableException({ code: "ANALYTICS_DATA_INVALID" });
  return {
    orderReference: row.orderReference,
    createdAt: createdAt.toISOString(),
    customerName: row.customerName.trim() || "Guest customer",
    productTotalKobo: amount,
    orderStatus: row.orderStatus,
    paymentStatus: row.paymentStatus,
    fulfilmentStatus: row.fulfilmentStatus,
  };
}
