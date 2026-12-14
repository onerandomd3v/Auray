import { BadRequestException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { DATABASE_POOL } from "../database/readiness.js";
import type { Pool } from "pg";

const orderStates = new Set(["pending", "confirmed", "completed", "on_hold", "cancelled"]);
const paymentStates = new Set(["pending", "paid", "partially_refunded", "refund_pending", "refunded", "failed", "cancelled", "disputed", "underpaid", "on_hold"]);
export const fulfilmentQueueStates = ["unfulfilled", "processing", "dispatched", "delivered", "returned"] as const;
const referencePattern = /^[A-Za-z0-9-]{1,40}$/;
const listSql = `
with payment_state as (
  select pa.order_id,
    case
      when bool_or(pa.status='disputed') then 'disputed'
      when bool_or(pa.status='underpaid') then 'underpaid'
      when bool_or(pa.status='on_hold') then 'on_hold'
      when bool_or(pa.status='succeeded') then
        case
          when exists (select 1 from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded') and coalesce((select sum(rr.amount_kobo) from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded'),0) >= coalesce(sum(pa.amount_kobo) filter (where pa.status='succeeded'),0) then 'refunded'
          when exists (select 1 from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rr.status in ('requested','pending','ambiguous')) then 'refund_pending'
          when coalesce((select sum(rr.amount_kobo) from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded'),0) > 0 then 'partially_refunded'
          else 'paid'
        end
      when bool_or(pa.status='pending') or bool_or(pa.status='created') then 'pending'
      when bool_or(pa.status='cancelled') then 'cancelled'
      else 'failed'
    end as status
  from payment_attempts pa group by pa.order_id
), latest_delivery as (
  select distinct on (q.order_id) q.order_id, q.id
  from delivery_quotes q
  where q.status in ('quoted','accepted')
  order by q.order_id, q.quoted_at desc, q.id desc
), delivery_state as (
  select o.id as order_id,
    case
      when ld.id is null and exists(select 1 from delivery_quotes q where q.order_id=o.id) then 'not_quoted'
      when ld.id is null then coalesce((select dpe.status from delivery_payment_events dpe where dpe.order_id=o.id and dpe.quote_id is null order by dpe.recorded_at desc,dpe.id desc limit 1),'not_quoted')
      else coalesce((select dpe.status from delivery_payment_events dpe where dpe.order_id=o.id and dpe.quote_id=ld.id order by dpe.recorded_at desc,dpe.id desc limit 1),'unpaid')
    end as status
  from orders o left join latest_delivery ld on ld.order_id=o.id
)
select o.id, o.order_reference as "orderReference", o.created_at as "createdAt",
  case o.order_status when 'pending_payment' then 'pending' when 'paid' then 'confirmed' else o.order_status end as "orderStatus",
  coalesce(ps.status,'pending') as "productPaymentStatus", o.fulfilment_status as "fulfilmentStatus",
  ds.status as "deliveryPaymentStatus", o.product_total_kobo::text as "productTotalKobo",
  o.customer_name as "customerName", o.customer_email as "customerEmail",
  o.customer_phone as "customerPhone", o.customer_whatsapp as "customerWhatsapp", o.customer_order_note as "customerOrderNote", o.delivery_address as "deliveryAddress",
  o.accepted_policy_version_id as "acceptedPolicyVersionId",
  coalesce((select jsonb_agg(jsonb_build_object('productName',oi.product_name_snapshot,'sku',oi.sku_snapshot,
    'size',oi.size_snapshot,'color',oi.color_snapshot,'quantity',oi.quantity,
    'unitPriceKobo',oi.unit_price_kobo::text,'lineTotalKobo',oi.line_total_kobo::text) order by oi.id)
    from order_items oi where oi.order_id=o.id),'[]'::jsonb) as items
from orders o
left join payment_state ps on ps.order_id=o.id
left join delivery_state ds on ds.order_id=o.id`;

type OrderRow = {
  id: string; orderReference: string; createdAt: Date; orderStatus: string; productPaymentStatus: string;
  fulfilmentStatus: string; deliveryPaymentStatus: string; productTotalKobo: string; customerName: string;
  customerEmail: string; customerPhone: string; customerWhatsapp: string | null; customerOrderNote: string | null; deliveryAddress: Record<string, unknown>;
  acceptedPolicyVersionId: string; items: Array<Record<string, unknown>>;
};

@Injectable()
export class AdminOrdersService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async list(query: Readonly<{ q?: string; orderStatus?: string; productPaymentStatus?: string; page: number; pageSize: number }>) {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    const filters: string[] = [];
    const values: unknown[] = [];
    if (query.q) { values.push(query.q); filters.push(`(position(lower($${values.length}) in lower(o.order_reference)) > 0 or position(lower($${values.length}) in lower(o.customer_name)) > 0 or position(lower($${values.length}) in lower(o.customer_email)) > 0)`); }
    if (query.orderStatus) {
      if (!orderStates.has(query.orderStatus)) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
      values.push(query.orderStatus);
      filters.push(`(case o.order_status when 'pending_payment' then 'pending' when 'paid' then 'confirmed' else o.order_status end)=$${values.length}`);
    }
    if (query.productPaymentStatus) {
      if (!paymentStates.has(query.productPaymentStatus)) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
      values.push(query.productPaymentStatus); filters.push(`coalesce(ps.status,'pending')=$${values.length}`);
    }
    const where = filters.length ? `where ${filters.join(" and ")}` : "";
    const count = await this.pool.query<{ total: string }>(`select count(*)::text as total from orders o left join (${paymentStateSubquery}) ps on ps.order_id=o.id ${where}`, [...values]);
    const total = Number(count.rows[0]?.total ?? 0);
    values.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = await this.pool.query<OrderRow>(`${listSql} ${where} order by o.created_at desc,o.id desc limit $${values.length - 1} offset $${values.length}`, values);
    return { data: rows.rows.map((row) => toOrderSummary(row)), total };
  }

  async get(reference: string) {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    if (!referencePattern.test(reference)) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
    const result = await this.pool.query<OrderRow>(`${listSql} where o.order_reference=$1 limit 1`, [reference]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
    const history = await this.pool.query<{ id: string; at: Date; action: string; nextStatus: string | null }>(
      `select id, occurred_at as at, action, null::text as "nextStatus" from audit_events
         where entity_type='order' and entity_id=$1::text and action='orders.guest_created'
       union all
       select pe.id, pe.recorded_at as at, 'payment.status_changed' as action, pe.next_status as "nextStatus"
         from payment_events pe join payment_attempts pa on pa.id=pe.payment_attempt_id where pa.order_id=$1::uuid
       order by at asc limit 100`, [row.id]);
    return { ...toOrderRecord(row), history: history.rows.map((entry) => entry.action === "orders.guest_created"
      ? { id: entry.id, at: entry.at.toISOString(), kind: "order_created", summary: "Order created" }
      : { id: entry.id, at: entry.at.toISOString(), kind: "payment_updated", summary: `Product payment status changed to ${safePaymentStatus(entry.nextStatus)}` }) };
  }

  async fulfilmentQueue(query: Readonly<{ status: typeof fulfilmentQueueStates[number]; page: number; pageSize: number }>) {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    const result = await this.pool.query<{ counts: Record<string, number>; total: string; rows: OrderRow[] }>(`
      with projected as (${listSql}), eligible as (
        select p.* from projected p
        where p.orderStatus='confirmed'
          and ((p.productPaymentStatus='paid' and p.fulfilmentStatus in ('unfulfilled','processing','dispatched','delivered','returned'))
            or (p.productPaymentStatus in ('partially_refunded','refund_pending','refunded') and p.fulfilmentStatus in ('delivered','returned')))
      ), counts as (
        select jsonb_object_agg(fulfilmentStatus, total)::jsonb as by_status
        from (select fulfilmentStatus, count(*)::int as total from eligible group by fulfilmentStatus) grouped
      ), selected as (
        select * from eligible where fulfilmentStatus=$1 order by createdAt desc, orderReference desc limit $2 offset $3
      )
      select coalesce((select by_status from counts),'{}'::jsonb) as counts,
        (select count(*)::text from eligible where fulfilmentStatus=$1) as total,
        coalesce((select jsonb_agg(to_jsonb(selected)) from selected),'[]'::jsonb) as rows`,
      [query.status, query.pageSize, (query.page - 1) * query.pageSize]);
    const value = result.rows[0];
    const data = (value?.rows ?? []).map((row) => {
      const order = toOrderRecord(row);
      return { ...toOrderSummary(row), itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0), locality: [order.deliveryAddress.city, order.deliveryAddress.state, order.deliveryAddress.country].filter(Boolean).join(", ") };
    });
    return { data, total: Number(value?.total ?? 0), counts: Object.fromEntries(fulfilmentQueueStates.map((state) => [state, Number(value?.counts?.[state] ?? 0)])) };
  }
}

const paymentStateSubquery = `
select pa.order_id,
  case
    when bool_or(pa.status='disputed') then 'disputed'
    when bool_or(pa.status='underpaid') then 'underpaid'
    when bool_or(pa.status='on_hold') then 'on_hold'
    when bool_or(pa.status='succeeded') then
      case
        when exists (select 1 from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded') and coalesce((select sum(rr.amount_kobo) from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded'),0) >= coalesce(sum(pa.amount_kobo) filter (where pa.status='succeeded'),0) then 'refunded'
        when exists (select 1 from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rr.status in ('requested','pending','ambiguous')) then 'refund_pending'
        when coalesce((select sum(rr.amount_kobo) from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id where rpa.order_id=pa.order_id and rpa.status='succeeded' and rr.status='succeeded'),0) > 0 then 'partially_refunded'
        else 'paid'
      end
    when bool_or(pa.status='pending') or bool_or(pa.status='created') then 'pending'
    when bool_or(pa.status='cancelled') then 'cancelled'
    else 'failed'
  end as status
from payment_attempts pa group by pa.order_id`;

function toOrderSummary(row: OrderRow) {
  const order = toOrderRecord(row);
  return {
    orderReference: order.orderReference, createdAt: order.createdAt, orderStatus: order.orderStatus,
    productPaymentStatus: order.productPaymentStatus, fulfilmentStatus: order.fulfilmentStatus,
    deliveryPaymentStatus: order.deliveryPaymentStatus, productTotalKobo: order.productTotalKobo,
    customer: { name: order.customer.name, email: order.customer.email, whatsapp: order.customer.whatsapp },
  };
}

function toOrderRecord(row: OrderRow) {
  const address = row.deliveryAddress;
  return {
    orderReference: row.orderReference, createdAt: row.createdAt.toISOString(), orderStatus: row.orderStatus,
    productPaymentStatus: row.productPaymentStatus, fulfilmentStatus: row.fulfilmentStatus,
    deliveryPaymentStatus: row.deliveryPaymentStatus, productTotalKobo: safeAmount(row.productTotalKobo),
    customer: { name: row.customerName, email: row.customerEmail, phone: row.customerPhone, whatsapp: row.customerWhatsapp ?? null },
    orderNote: row.customerOrderNote ?? null,
    deliveryAddress: {
      line1: stringField(address, "line1"), line2: nullableStringField(address, "line2"),
      city: stringField(address, "city"), state: stringField(address, "state"),
      postalCode: nullableStringField(address, "postalCode"), country: stringField(address, "country"),
    }, acceptedPolicyVersionId: row.acceptedPolicyVersionId,
    items: row.items.map((item) => ({
      productName: requiredString(item, "productName"), sku: requiredString(item, "sku"),
      size: requiredString(item, "size"), color: requiredString(item, "color"),
      quantity: Number(item.quantity), unitPriceKobo: safeAmount(String(item.unitPriceKobo)), lineTotalKobo: safeAmount(String(item.lineTotalKobo)),
    })), history: [],
  };
}

function safeAmount(value: string): number {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) throw new ServiceUnavailableException({ code: "ADMIN_ORDER_DATA_INVALID" });
  const amount = BigInt(value);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new ServiceUnavailableException({ code: "ADMIN_ORDER_DATA_INVALID" });
  return Number(amount);
}
function stringField(value: Record<string, unknown>, key: string) { return requiredString(value, key); }
function nullableStringField(value: Record<string, unknown>, key: string) { const field = value[key]; return field === null || field === undefined || field === "" ? null : typeof field === "string" ? field : null; }
function requiredString(value: Record<string, unknown>, key: string) { const field = value[key]; if (typeof field !== "string") throw new ServiceUnavailableException({ code: "ADMIN_ORDER_DATA_INVALID" }); return field; }
function safePaymentStatus(value: string | null) { return value && ["created", "pending", "succeeded", "failed", "cancelled", "disputed", "underpaid", "on_hold"].includes(value) ? value.replaceAll("_", " ") : "updated"; }
