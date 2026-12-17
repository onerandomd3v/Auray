import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Pool } from "pg";
import { DATABASE_POOL } from "../database/readiness.js";
import { createCustomerForOrder, lockAndMatchCustomer, lockCustomerIdentityContacts, normalizeCustomerIdentity } from "./customer-identity.js";
import { adminOrderPaymentStateSql } from "../commerce/order-payment-state.sql.js";
import { orderFinancialTotalsSql } from "../reporting/financial-facts.js";
import { assertMcpWriteScopes, runMcpWriteTransactionEntryHook, runMcpWriteTransactionHook, type McpWriteActor } from "../mcp/mcp-write-capabilities.js";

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
    const selection = `select c.* from customers c join (
      select o.customer_id,min(o.created_at) as first_order_at from orders o group by o.customer_id
    ) ordering on ordering.customer_id=c.id where true ${filter}
      order by ordering.first_order_at asc,c.id asc limit $${values.length - 1} offset $${values.length}`;
    const rows = await pool.query(`${customerSummarySql(selection)} order by stats.first_order_at asc,c.id asc`, values);
    return { data: rows.rows.map(mapCustomer), total: Number(total.rows[0]?.total ?? 0), page: query.page, pageSize: query.pageSize };
  }

  async correctionTargets(query: { page: number; pageSize: number; q?: string; excludeCustomerId?: string }) {
    this.requireReadsEnabled();
    const pool = this.requirePool();
    const values: unknown[] = [query.excludeCustomerId ?? null];
    let filter = "where ($1::uuid is null or c.id <> $1::uuid)";
    if (query.q) {
      values.push(query.q);
      const search = values.length;
      filter += ` and (position(lower($${search}) in lower(c.display_name))>0 or position(lower($${search}) in lower(c.email))>0 or position(lower($${search}) in lower(c.phone))>0 or position(lower($${search}) in lower(coalesce(c.whatsapp_number,'')))>0)`;
    }
    const total = await pool.query<{ total: string }>(`select count(*)::text as total from customers c ${filter}`, values);
    values.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = await pool.query(
      `select c.id,c.display_name as "displayName",c.email,c.phone,c.whatsapp_number as "whatsappNumber"
         from customers c ${filter}
        order by lower(c.display_name),c.created_at,c.id limit $${values.length - 1} offset $${values.length}`,
      values,
    );
    return { data: rows.rows, total: Number(total.rows[0]?.total ?? 0), page: query.page, pageSize: query.pageSize };
  }

  async detail(customerId: string, page: number, pageSize: number) {
    this.requireReadsEnabled();
    const pool = this.requirePool();
    if (!UUID.test(customerId)) throw new NotFoundException({ code: "CUSTOMER_NOT_FOUND" });
    const customer = await pool.query(`${customerSummarySql("select c.* from customers c where c.id=$1")} limit 1`, [customerId]);
    if (!customer.rows[0]) throw new NotFoundException({ code: "CUSTOMER_NOT_FOUND" });
    const count = await pool.query<{ total: string }>("select count(*)::text as total from orders where customer_id=$1", [customerId]);
    const orders = await pool.query(
      `select o.order_reference as "orderReference",o.created_at as "createdAt",
              case o.order_status when 'pending_payment' then 'pending' when 'paid' then 'confirmed' else o.order_status end as "orderStatus",
              o.fulfilment_status as "fulfilmentStatus",o.product_total_kobo::text as "productTotalKobo",
              o.customer_name as "customerName",o.customer_email as "customerEmail",o.customer_phone as "customerPhone",
              o.customer_whatsapp as "customerWhatsapp",
              coalesce(ps.status,'pending') as "productPaymentStatus",
              coalesce(pay.paid,false) as "successfullyPaid",
              coalesce(pay.net_kobo,'0') as "netProductSpendKobo"
         from orders o left join (${orderFinancialTotalsSql}) pay on pay.order_id=o.id
         left join (${adminOrderPaymentStateSql}) ps on ps.order_id=o.id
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
    createSeparateProfile?: boolean; reasonCode: string; actorAdminId?: number; mcpActor?: McpWriteActor;
  }) {
    if (input.mcpActor) assertMcpWriteScopes(input.mcpActor, "correct_order_customer_association");
    if ((input.actorAdminId === undefined) === (input.mcpActor === undefined)) throw new BadRequestException({ code: "CUSTOMER_ASSOCIATION_CORRECTION_INVALID" });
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
      await runMcpWriteTransactionEntryHook(input.mcpActor, { kind: "postgres", handle: client });
      const beforeLock = await client.query<{id:string;name:string;email:string;phone:string}>(
        `select id,customer_name as name,customer_email as email,customer_phone as phone
           from orders where order_reference=$1`, [input.orderReference]);
      const preliminary = beforeLock.rows[0];
      if (!preliminary) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
      await lockCustomerIdentityContacts((statement, values = []) => client.query(statement, values), [
        normalizeCustomerIdentity({ name: preliminary.name, email: preliminary.email, phone: preliminary.phone }),
      ]);
      const orderResult = await client.query<{id:string;customerId:string|null;name:string;email:string;phone:string;whatsapp:string|null}>(
        `select id,customer_id as "customerId",customer_name as name,customer_email as email,customer_phone as phone,customer_whatsapp as whatsapp
           from orders where order_reference=$1 for update`, [input.orderReference]);
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
      if (order.id !== preliminary.id || order.name !== preliminary.name || order.email !== preliminary.email || order.phone !== preliminary.phone) {
        throw new ConflictException({ code: "CUSTOMER_ASSOCIATION_STALE" });
      }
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
         values($1,$2,'order',$3,$4::jsonb)`,
        [input.actorAdminId ?? null, input.mcpActor ? "mcp.customer.association_corrected" : "customer.association_corrected", order.id,
          JSON.stringify({ previousCustomerId: order.customerId, customerId: targetCustomerId, reasonCode: input.reasonCode,
            ...(input.mcpActor ? mcpCustomerActorDetails(input.mcpActor) : {}) })],
      );
      const result = { orderReference: input.orderReference, previousCustomerId: order.customerId, customerId: targetCustomerId };
      await runMcpWriteTransactionHook(input.mcpActor, { kind: "postgres", handle: client }, result);
      await client.query("commit");
      return result;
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
    if (!this.readsEnabled()) throw new ServiceUnavailableException({ code: "CUSTOMERS_READS_NOT_READY" });
  }

  readsEnabled(): boolean { return process.env.CUSTOMERS_READS_ENABLED === "true"; }
}

function mcpCustomerActorDetails(actor: McpWriteActor) {
  assertMcpWriteScopes(actor, "correct_order_customer_association");
  return { integrationId: actor.integrationId, oauthClientId: actor.clientId, requestId: actor.requestId,
    operationIdentity: actor.operationIdentity ?? null, actionId: actor.trustedOwnerApproval?.actionId ?? null,
    approvalOwnerAdminId: actor.trustedOwnerApproval?.ownerAdminId ?? null };
}

function customerSummarySql(selectedCustomers: string) {
  return `
with selected_customers as (${selectedCustomers}), payment_financials as (${orderFinancialTotalsSql}), stats as (
 select o.customer_id,min(o.created_at) as first_order_at,max(o.created_at) as most_recent_order_at,count(*) as order_count,
   count(*) filter(where coalesce(pay.paid,false)) as paid_order_count,
   coalesce(sum(pay.net_kobo::numeric),0)::text as net_product_spend_kobo
 from orders o join selected_customers selected on selected.id=o.customer_id
 left join payment_financials pay on pay.order_id=o.id group by o.customer_id
)
select c.id,c.display_name as "displayName",c.email,c.phone,c.whatsapp_number as "whatsappNumber",
  stats.first_order_at as "firstOrderAt",stats.most_recent_order_at as "mostRecentOrderAt",
  stats.order_count::int as "orderCount",stats.paid_order_count::int as "paidOrderCount",
  (stats.paid_order_count>=2) as "returningCustomer",stats.net_product_spend_kobo as "netProductSpendKobo"
from selected_customers c join stats on stats.customer_id=c.id`;
}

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
