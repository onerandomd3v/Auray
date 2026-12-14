import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Pool } from "pg";
import { DATABASE_POOL } from "../database/readiness.js";
import { createCustomerForOrder, lockAndMatchCustomer } from "./customer-identity.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REFERENCE = /^[A-Za-z0-9-]{1,40}$/;
const CORRECTION_REASONS = new Set(["INCORRECT_ASSOCIATION", "SHARED_CONTACT", "CUSTOMER_REQUEST", "OPERATOR_REVIEW"]);

@Injectable()
export class CustomersService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async list(query: { page: number; pageSize: number; q?: string }) {
    this.requireReadsEnabled();
    const pool = this.requirePool();
    const values: unknown[] = [];
    const filter = query.q ? (values.push(query.q), `and (position(lower($1) in lower(c.display_name))>0 or position(lower($1) in lower(c.email))>0 or position(lower($1) in lower(c.phone))>0 or position(lower($1) in lower(coalesce(c.whatsapp_number,'')))>0)`) : "";
    const total = await pool.query<{ total: string }>(`select count(*)::text as total from customers c where exists (select 1 from orders o where o.customer_id=c.id) ${filter}`, values);
    values.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = await pool.query(`${customerSummarySql} where exists(select 1 from orders o where o.customer_id=c.id) ${filter} order by stats.first_order_at asc,c.id asc limit $${values.length - 1} offset $${values.length}`, values);
    return { data: rows.rows.map(mapCustomer), total: Number(total.rows[0]?.total ?? 0), page: query.page, pageSize: query.pageSize };
  }

  async detail(customerId: string, page: number, pageSize: number) {
    this.requireReadsEnabled();
    const pool = this.requirePool();
    if (!UUID.test(customerId)) throw new NotFoundException({ code: "CUSTOMER_NOT_FOUND" });
    const customer = await pool.query(`${customerSummarySql} where c.id=$1 limit 1`, [customerId]);
    if (!customer.rows[0]) throw new NotFoundException({ code: "CUSTOMER_NOT_FOUND" });
    const count = await pool.query<{ total: string }>("select count(*)::text as total from orders where customer_id=$1", [customerId]);
    const orders = await pool.query(
      `select o.order_reference as "orderReference",o.created_at as "createdAt",o.order_status as "orderStatus",
              o.fulfilment_status as "fulfilmentStatus",o.product_total_kobo::text as "productTotalKobo",
              o.customer_name as "customerName",o.customer_email as "customerEmail",o.customer_phone as "customerPhone",
              o.customer_whatsapp as "customerWhatsapp",
              coalesce((select pa.status from payment_attempts pa where pa.order_id=o.id order by pa.created_at desc,pa.id desc limit 1),'created') as "productPaymentStatus",
              coalesce(pay.paid,false) as "successfullyPaid",
              coalesce(pay.net_kobo,0)::text as "netProductSpendKobo"
         from orders o left join (${orderFinancialsSql}) pay on pay.order_id=o.id
        where o.customer_id=$1 order by o.created_at desc,o.id desc limit $2 offset $3`,
      [customerId, pageSize, (page - 1) * pageSize],
    );
    return { ...mapCustomer(customer.rows[0]), orders: orders.rows.map((row) => ({
      ...row, createdAt: new Date(row.createdAt as string | Date).toISOString(),
      productTotalKobo: safeKobo(String(row.productTotalKobo)), netProductSpendKobo: safeKobo(String(row.netProductSpendKobo)),
    })), orderHistory: { total: Number(count.rows[0]?.total ?? 0), page, pageSize } };
  }

  async correctAssociation(input: {
    orderReference: string; expectedCustomerId: string | null; targetCustomerId?: string;
    createSeparateProfile?: boolean; reasonCode: string; actorAdminId: number;
  }) {
    const pool = this.requirePool();
    if (!REFERENCE.test(input.orderReference) || (input.expectedCustomerId !== null && !UUID.test(input.expectedCustomerId)) ||
      (input.targetCustomerId !== undefined && !UUID.test(input.targetCustomerId)) ||
      (input.createSeparateProfile !== true && input.targetCustomerId === undefined) ||
      (input.createSeparateProfile === true && input.targetCustomerId !== undefined) || !CORRECTION_REASONS.has(input.reasonCode)) {
      throw new BadRequestException({ code: "CUSTOMER_ASSOCIATION_CORRECTION_INVALID" });
    }
    const client = await pool.connect();
    try {
      await client.query("begin");
      const orderResult = await client.query<{id:string;customerId:string|null;name:string;email:string;phone:string;whatsapp:string|null}>(
        `select id,customer_id as "customerId",customer_name as name,customer_email as email,customer_phone as phone,customer_whatsapp as whatsapp
           from orders where order_reference=$1 for update`, [input.orderReference]);
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
      if (order.customerId !== input.expectedCustomerId) throw new ConflictException({ code: "CUSTOMER_ASSOCIATION_STALE" });
      const customerIds = [order.customerId, input.targetCustomerId].filter((id): id is string => Boolean(id)).sort();
      for (const id of [...new Set(customerIds)]) {
        const found = await client.query("select id from customers where id=$1 for update", [id]);
        if (!found.rows[0]) throw new NotFoundException({ code: "CUSTOMER_NOT_FOUND" });
      }
      const match = await lockAndMatchCustomer((text, values = []) => client.query(text, values), { name: order.name, email: order.email, phone: order.phone });
      const targetCustomerId = input.createSeparateProfile
        ? await createCustomerForOrder((text, values = []) => client.query(text, values), { ...order, id: order.id }, match.identity, null)
        : input.targetCustomerId!;
      await client.query("update orders set customer_id=$2 where id=$1", [order.id, targetCustomerId]);
      await client.query(
        `insert into audit_events(actor_admin_id,action,entity_type,entity_id,details)
         values($1,'customer.association_corrected','order',$2,$3::jsonb)`,
        [input.actorAdminId, order.id, JSON.stringify({ previousCustomerId: order.customerId, customerId: targetCustomerId, reasonCode: input.reasonCode })],
      );
      await client.query("commit");
      return { orderReference: input.orderReference, previousCustomerId: order.customerId, customerId: targetCustomerId };
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally { client.release(); }
  }

  private requirePool(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }

  private requireReadsEnabled(): void {
    if (process.env.CUSTOMERS_READS_ENABLED !== "true") throw new ServiceUnavailableException({ code: "CUSTOMERS_READS_NOT_READY" });
  }
}

const orderFinancialsSql = `
  select pa.order_id,
    bool_or(pa.status='succeeded' and pa.provider='bachs' and pa.provider_currency='NGN'
      and pa.provider_amount is not null and pa.provider_amount::numeric*100=pa.amount_kobo
      and pa.provider_amount_unit='decimal_major'
      and pa.provider_amount_paid is not null and pa.provider_reference is not null and pa.provider_session_id is not null
      and pa.confirmed_at is not null
      and exists(select 1 from payment_events pe where pe.payment_attempt_id=pa.id and pe.next_status='succeeded' and pe.event_type='provider_reconciled_success')
      and not exists(select 1 from payment_attempts active where active.order_id=pa.order_id and active.status in ('disputed','on_hold'))) as paid,
    sum(pa.amount_kobo) filter(where pa.status='succeeded' and pa.provider='bachs' and pa.provider_currency='NGN'
      and pa.provider_amount is not null and pa.provider_amount::numeric*100=pa.amount_kobo
      and pa.provider_amount_unit='decimal_major'
      and pa.provider_amount_paid is not null and pa.provider_reference is not null and pa.provider_session_id is not null
      and pa.confirmed_at is not null
      and exists(select 1 from payment_events pe where pe.payment_attempt_id=pa.id and pe.next_status='succeeded' and pe.event_type='provider_reconciled_success')
      and not exists(select 1 from payment_attempts active where active.order_id=pa.order_id and active.status in ('disputed','on_hold')))
    - coalesce((select sum(rr.amount_kobo) from refund_requests rr join payment_attempts rpa on rpa.id=rr.payment_attempt_id
      where rpa.order_id=pa.order_id and rr.status='succeeded' and rpa.status='succeeded'
        and exists(select 1 from refund_events re where re.refund_request_id=rr.id and re.status='succeeded')),0) as net_kobo
  from payment_attempts pa group by pa.order_id`;

const customerSummarySql = `
with payment_financials as (${orderFinancialsSql}), stats as (
 select o.customer_id,min(o.created_at) as first_order_at,max(o.created_at) as most_recent_order_at,count(*) as order_count,
   count(*) filter(where coalesce(pay.paid,false)) as paid_order_count,
   coalesce(sum(pay.net_kobo),0)::text as net_product_spend_kobo
 from orders o left join payment_financials pay on pay.order_id=o.id where o.customer_id is not null group by o.customer_id
)
select c.id,c.display_name as "displayName",c.email,c.phone,c.whatsapp_number as "whatsappNumber",
  stats.first_order_at as "firstOrderAt",stats.most_recent_order_at as "mostRecentOrderAt",
  stats.order_count::int as "orderCount",stats.paid_order_count::int as "paidOrderCount",
  (stats.paid_order_count>=2) as "returningCustomer",stats.net_product_spend_kobo as "netProductSpendKobo"
from customers c join stats on stats.customer_id=c.id`;

function mapCustomer(row: Record<string, unknown>) {
  return {
    id: row.id, displayName: row.displayName, email: row.email, phone: row.phone, whatsappNumber: row.whatsappNumber ?? null,
    firstOrderAt: iso(row.firstOrderAt), mostRecentOrderAt: iso(row.mostRecentOrderAt),
    orderCount: Number(row.orderCount), paidOrderCount: Number(row.paidOrderCount), returningCustomer: row.returningCustomer === true,
    netProductSpendKobo: safeKobo(String(row.netProductSpendKobo ?? "0")), currency: "NGN", reportingTimezone: "Africa/Lagos",
  };
}
function iso(value: unknown): string | null { return value ? new Date(value as string | Date).toISOString() : null; }
function safeKobo(value: string): string { if (!/^-?(0|[1-9]\d*)$/.test(value)) throw new ServiceUnavailableException({ code: "CUSTOMER_METRIC_INVALID" }); return value; }
