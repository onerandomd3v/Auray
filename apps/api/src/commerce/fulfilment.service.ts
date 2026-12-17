import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { DATABASE_POOL } from "../database/readiness.js";
import type { Pool, PoolClient } from "pg";
import { assertMcpWriteScopes, runMcpWriteTransactionEntryHook, runMcpWriteTransactionHook, type McpWriteActor, type McpWriteCapability } from "../mcp/mcp-write-capabilities.js";

export type FulfilmentStatus = "unfulfilled" | "processing" | "dispatched" | "delivered" | "returned";
export type DeliveryQuoteStatus = "quoted" | "accepted" | "declined" | "superseded";
export type DeliveryPaymentStatus = "unpaid" | "paid" | "waived" | "refunded";

const fulfilmentTransitions: Record<FulfilmentStatus, readonly FulfilmentStatus[]> = {
  unfulfilled: ["processing"], processing: ["dispatched"], dispatched: ["delivered"], delivered: ["returned"], returned: [],
};
const deliveryPaymentTransitions: Record<DeliveryPaymentStatus | "none", readonly DeliveryPaymentStatus[]> = {
  none: ["unpaid", "paid", "waived"], unpaid: ["paid", "waived"], paid: ["refunded"], waived: [], refunded: [],
};

export function isFulfilmentTransition(from: string, to: string): to is FulfilmentStatus {
  return Object.hasOwn(fulfilmentTransitions, from) && fulfilmentTransitions[from as FulfilmentStatus].includes(to as FulfilmentStatus);
}
export function isDeliveryPaymentTransition(from: string | null, to: string): to is DeliveryPaymentStatus {
  const state = from === null ? "none" : from;
  return Object.hasOwn(deliveryPaymentTransitions, state) && deliveryPaymentTransitions[state as keyof typeof deliveryPaymentTransitions].includes(to as DeliveryPaymentStatus);
}

type OrderRow = { id: string; orderReference: string; orderStatus: string; fulfilmentStatus: FulfilmentStatus; productTotalKobo: string; updatedAt: string };
type QuoteRow = { id: string; orderId: string; amountKobo: string; currency: string; status: DeliveryQuoteStatus; notes: string | null; quotedBy: number | null; quotedAt: Date; acceptedAt: Date | null; supersededAt: Date | null };
type PaymentRow = { status: string | null };
type ExpectedDeliveryState = Readonly<{
  expectedVersion: string;
  expectedQuote: { id: string; status: DeliveryQuoteStatus } | null;
  expectedPayment: { id: string; status: DeliveryPaymentStatus } | null;
}>;
type DeliveryProjection = { quote: Record<string, unknown> | null; activeQuote: { id: string; status: DeliveryQuoteStatus } | null; event: Record<string, unknown> | null };

const deliveryProjectionSql = `with latest_quote as (
    select id,quoted_amount_kobo::text as "amountKobo",currency,status,notes,quoted_by as "quotedBy",quoted_at as "quotedAt",accepted_at as "acceptedAt",superseded_at as "supersededAt"
    from delivery_quotes where order_id=$1 order by quoted_at desc,id desc limit 1
  ), active_quote as (
    select id,status from delivery_quotes where order_id=$1 and status in ('quoted','accepted') order by quoted_at desc,id desc limit 1
  ), latest_event as (
    select dpe.id,dpe.status,dpe.quote_id as "quoteId",dpe.notes,dpe.recorded_by as "recordedBy",dpe.recorded_at as "recordedAt"
    from delivery_payment_events dpe where dpe.order_id=$1 and (
      dpe.quote_id=(select id from active_quote)
      or (dpe.quote_id is null and not exists(select 1 from delivery_quotes q where q.order_id=$1))
    ) order by dpe.recorded_at desc,dpe.id desc limit 1
  ) select (select row_to_json(q) from latest_quote q) as quote, (select row_to_json(q) from active_quote q) as "activeQuote", (select row_to_json(e) from latest_event e) as event`;

@Injectable()
export class FulfilmentService {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}
  private db(): Pool { if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" }); return this.pool; }
  private async transaction<T>(fn: (client: PoolClient) => Promise<T>, mcpActor?: McpWriteActor): Promise<T> {
    const client = await this.db().connect();
    try { await client.query("begin"); await runMcpWriteTransactionEntryHook(mcpActor, { kind: "postgres", handle: client }); const result = await fn(client); await client.query("commit"); return result; }
    catch (error) { await client.query("rollback"); throw error; } finally { client.release(); }
  }
  private async lockOrder(client: PoolClient, reference: string): Promise<OrderRow> {
    const result = await client.query<OrderRow>(`select id,order_reference as "orderReference",order_status as "orderStatus",
      fulfilment_status as "fulfilmentStatus",product_total_kobo::text as "productTotalKobo",to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "updatedAt"
      from orders where order_reference=$1 for update`, [reference]);
    if (!result.rows[0]) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
    return result.rows[0];
  }
  private async assertExpectedDeliveryState(client: PoolClient, order: OrderRow, expected: ExpectedDeliveryState): Promise<void> {
    if (expected.expectedVersion !== order.updatedAt) throw new ConflictException({ code: "ORDER_VERSION_CONFLICT", currentVersion: order.updatedAt });
    const projection = await this.deliveryProjection(client, order.id);
    const latestQuote = projection.quote as { id: string; status: DeliveryQuoteStatus } | null;
    const currentQuote = latestQuote;
    if ((currentQuote?.id ?? null) !== (expected.expectedQuote?.id ?? null) || (currentQuote?.status ?? null) !== (expected.expectedQuote?.status ?? null)) throw new ConflictException({ code: "DELIVERY_QUOTE_STATE_CONFLICT" });
    const currentPayment = projection.event as { id: string; status: DeliveryPaymentStatus } | null;
    if ((currentPayment?.id ?? null) !== (expected.expectedPayment?.id ?? null) || (currentPayment?.status ?? null) !== (expected.expectedPayment?.status ?? null)) throw new ConflictException({ code: "DELIVERY_PAYMENT_STATE_CONFLICT" });
  }
  private async deliveryProjection(queryable: Pick<Pool, "query"> | Pick<PoolClient, "query">, orderId: string): Promise<DeliveryProjection> {
    const result = await queryable.query<DeliveryProjection>(deliveryProjectionSql, [orderId]);
    return result.rows[0] ?? { quote: null, activeQuote: null, event: null };
  }
  private async requirePaid(client: PoolClient, order: OrderRow, allowExistingRefund = false): Promise<void> {
    const payment = await client.query<PaymentRow>(`select status from payment_attempts where order_id=$1 and provider='bachs'
      order by created_at desc,id desc limit 1 for share`, [order.id]);
    if (order.orderStatus !== "paid" || payment.rows[0]?.status !== "succeeded")
      throw new ConflictException({ code: "ORDER_PAYMENT_NOT_VERIFIED" });
    if (allowExistingRefund) return;
    const refund = await client.query<{ blocked: boolean }>(`select exists(select 1 from refund_requests rr join payment_attempts pa on pa.id=rr.payment_attempt_id
      where pa.order_id=$1 and rr.status in ('requested','pending','ambiguous','succeeded')) as blocked`, [order.id]);
    if (refund.rows[0]?.blocked) throw new ConflictException({ code: "ORDER_REFUND_BLOCKS_FULFILMENT" });
  }
  async read(reference: string, options: { includeDelivery?: boolean; includeProductPayment?: boolean } = {}) {
    const order = await this.db().query<OrderRow>(`select id,order_reference as "orderReference",order_status as "orderStatus",
      fulfilment_status as "fulfilmentStatus",product_total_kobo::text as "productTotalKobo",to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "updatedAt"
      from orders where order_reference=$1`, [reference]);
    const row = order.rows[0]; if (!row) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
    const [payment, delivery] = await Promise.all([
      options.includeProductPayment === false ? Promise.resolve({ rows: [] as Array<{ status: string }> }) : this.db().query<{ status: string }>(`select status from payment_attempts where order_id=$1 and provider='bachs' order by created_at desc,id desc limit 1`, [row.id]),
      options.includeDelivery === false ? Promise.resolve({ rows: [] as DeliveryProjection[] }) : this.deliveryProjection(this.db(), row.id).then(projection => ({ rows: [projection] })),
    ]);
    return { orderReference: row.orderReference, orderStatus: row.orderStatus, fulfilmentStatus: row.fulfilmentStatus,
      productPaymentStatus: options.includeProductPayment === false ? null : payment.rows[0]?.status ?? "created", productTotal: { amountKobo: Number(row.productTotalKobo), currency: "NGN" },
      latestDeliveryQuote: delivery.rows[0]?.quote ?? null, latestDeliveryPayment: delivery.rows[0]?.event ?? null, version: row.updatedAt };
  }
  async history(reference: string) {
    const result = await this.db().query(`select id,actor_admin_id as "actorAdminId",action,entity_type as "entityType",details,occurred_at as "occurredAt"
      from audit_events where entity_type in ('order','delivery_quote','delivery_payment_event') and
      (entity_id=(select id::text from orders where order_reference=$1) or details->>'orderReference'=$1)
      order by occurred_at desc,id desc limit 100`, [reference]);
    if (!result.rows.length) { const exists = await this.db().query("select 1 from orders where order_reference=$1", [reference]); if (!exists.rowCount) throw new NotFoundException({ code: "ORDER_NOT_FOUND" }); }
    return { data: result.rows };
  }
  async historyPage(reference: string, limit: number, cursor?: string) {
    return this.eventHistoryPage(reference, limit, cursor, "all");
  }
  async fulfilmentHistoryPage(reference: string, limit: number, cursor?: string) {
    return this.eventHistoryPage(reference, limit, cursor, "fulfilment");
  }
  async deliveryHistoryPage(reference: string, limit: number, cursor?: string) {
    return this.eventHistoryPage(reference, limit, cursor, "delivery");
  }
  private async eventHistoryPage(reference: string, limit: number, cursor: string | undefined, kind: "all" | "fulfilment" | "delivery") {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new BadRequestException({ code: "FULFILMENT_HISTORY_PAGE_INVALID" });
    const before = decodeFulfilmentCursor(cursor);
    const eventFilter = kind === "fulfilment"
      ? "entity_type='order' and action like 'order.fulfilment.%'"
      : kind === "delivery"
        ? "entity_type in ('delivery_quote','delivery_payment_event')"
        : "entity_type in ('order','delivery_quote','delivery_payment_event')";
    const exists = await this.db().query("select 1 from orders where order_reference=$1", [reference]);
    if (!exists.rowCount) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
    if (before) {
      const anchor = await this.db().query(`select 1 from audit_events where id=$1 and ${eventFilter}
        and (entity_id=(select id::text from orders where order_reference=$2) or details->>'orderReference'=$2)`, [before.id, reference]);
      if (anchor.rowCount !== 1) throw new BadRequestException({ code: "FULFILMENT_CURSOR_INVALID" });
    }
    const rows = (await this.db().query<{ id: string; at: string; action: string; entityType: string }>(
      `select id,to_char(occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,action,entity_type as "entityType" from audit_events
       where ${eventFilter}
         and (entity_id=(select id::text from orders where order_reference=$1) or details->>'orderReference'=$1)
         and ($2::timestamptz is null or (occurred_at,id)<($2::timestamptz,$3::uuid))
       order by occurred_at desc,id desc limit $4`,
      [reference, before?.at ?? null, before?.id ?? null, limit + 1],
    )).rows;
    const more = rows.length > limit; const data = rows.slice(0, limit); const last = data.at(-1);
    return { data, nextCursor: more && last ? Buffer.from(JSON.stringify({ at: last.at, id: last.id })).toString("base64url") : null };
  }
  async transition(reference: string, next: FulfilmentStatus, actorId: number | null, expectedUpdatedAt?: string, mcpActor?: McpWriteActor) {
    if (mcpActor) assertMcpWriteScopes(mcpActor, "transition_fulfilment");
    return this.transaction(async client => {
      const order = await this.lockOrder(client, reference);
      if (expectedUpdatedAt && expectedUpdatedAt !== order.updatedAt) throw new ConflictException({ code: "ORDER_VERSION_CONFLICT", currentVersion: order.updatedAt });
      if (order.fulfilmentStatus === next) {
        await this.requirePaid(client, order, next === "returned");
        const unchanged = { orderReference: reference, fulfilmentStatus: next, version: order.updatedAt, unchanged: true };
        await runMcpWriteTransactionHook(mcpActor, { kind: "postgres", handle: client }, unchanged);
        return unchanged;
      }
      if (!isFulfilmentTransition(order.fulfilmentStatus, next)) throw new ConflictException({ code: "FULFILMENT_TRANSITION_INVALID", currentStatus: order.fulfilmentStatus });
      await this.requirePaid(client, order, next === "returned");
      const saved = await client.query<{ updatedAt: string }>(`update orders set fulfilment_status=$2,updated_at=clock_timestamp() where id=$1 returning to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "updatedAt"`, [order.id, next]);
      await client.query(`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,$2,'order',$3,$4::jsonb)`,
        [actorId, `order.fulfilment.${next}`, order.id, JSON.stringify({ orderReference: reference, previousStatus: order.fulfilmentStatus, newStatus: next, ...(mcpActor ? mcpActorDetails(mcpActor, "transition_fulfilment") : {}) })]);
      const result = { orderReference: reference, fulfilmentStatus: next, version: saved.rows[0]!.updatedAt, unchanged: false };
      await runMcpWriteTransactionHook(mcpActor, { kind: "postgres", handle: client }, result);
      return result;
    }, mcpActor);
  }
  async createQuote(reference: string, input: { amountKobo: number; notes?: string | null }, actorId: number | null, expected?: ExpectedDeliveryState, mcpActor?: McpWriteActor) {
    if (mcpActor) assertMcpWriteScopes(mcpActor, "create_delivery_quote");
    return this.transaction(async client => {
      const order = await this.lockOrder(client, reference);
      if (expected) await this.assertExpectedDeliveryState(client, order, expected);
      if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) throw new UnprocessableEntityException({ code: "DELIVERY_QUOTE_AMOUNT_INVALID" });
      if (input.notes !== undefined && input.notes !== null && (typeof input.notes !== "string" || input.notes.length > 1000 || /\p{Cc}/u.test(input.notes))) throw new UnprocessableEntityException({ code: "DELIVERY_QUOTE_NOTES_INVALID" });
      const superseded = await client.query<{ id: string }>(`update delivery_quotes set status='superseded',superseded_at=clock_timestamp() where order_id=$1 and status='quoted' returning id`, [order.id]);
      for (const prior of superseded.rows) await client.query(`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'delivery_quote.status_changed','delivery_quote',$2,$3::jsonb)`,
        [actorId, prior.id, JSON.stringify({ orderReference: reference, previousStatus: "quoted", newStatus: "superseded", reason: "replacement_quote_created", ...(mcpActor ? mcpActorDetails(mcpActor, "create_delivery_quote") : {}) })]);
      const quote = await client.query<QuoteRow>(`insert into delivery_quotes(order_id,quoted_amount_kobo,currency,status,notes,quoted_by,quoted_at)
        values($1,$2,'NGN','quoted',$3,$4,clock_timestamp()) returning id,order_id as "orderId",quoted_amount_kobo::text as "amountKobo",currency,status,notes,quoted_by as "quotedBy",quoted_at as "quotedAt",accepted_at as "acceptedAt",superseded_at as "supersededAt"`,
        [order.id, String(input.amountKobo), input.notes?.trim() || null, actorId]);
      const row = quote.rows[0]!;
      await client.query(`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'delivery_quote.created','delivery_quote',$2,$3::jsonb)`,
        [actorId, row.id, JSON.stringify({ orderReference: reference, amountKobo: input.amountKobo, currency: "NGN", status: row.status, ...(mcpActor ? mcpActorDetails(mcpActor, "create_delivery_quote") : {}) })]);
      await runMcpWriteTransactionHook(mcpActor, { kind: "postgres", handle: client }, row);
      return row;
    }, mcpActor);
  }
  async quoteHistory(reference: string) {
    const result = await this.db().query(`select dq.id,dq.quoted_amount_kobo::text as "amountKobo",dq.currency,dq.status,dq.notes,dq.quoted_by as "quotedBy",dq.quoted_at as "quotedAt",dq.accepted_at as "acceptedAt",dq.superseded_at as "supersededAt"
      from delivery_quotes dq join orders o on o.id=dq.order_id where o.order_reference=$1 order by dq.quoted_at desc,dq.id desc`, [reference]);
    if (!result.rowCount) { const exists = await this.db().query("select 1 from orders where order_reference=$1", [reference]); if (!exists.rowCount) throw new NotFoundException({ code: "ORDER_NOT_FOUND" }); }
    return { data: result.rows };
  }
  async quoteHistoryPage(reference: string, limit: number, cursor?: string) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new BadRequestException({ code: "DELIVERY_QUOTE_PAGE_INVALID" });
    const before = decodeFulfilmentCursor(cursor);
    if (before) {
      const anchor = await this.db().query(`select 1 from delivery_quotes dq join orders o on o.id=dq.order_id
        where dq.id=$1 and o.order_reference=$2`, [before.id, reference]);
      if (anchor.rowCount !== 1) throw new BadRequestException({ code: "DELIVERY_QUOTE_CURSOR_INVALID" });
    }
    const rows = (await this.db().query<{ id: string; amountKobo: string; currency: string; status: string; quotedAt: string; acceptedAt: string | null; supersededAt: string | null }>(
      `select dq.id,dq.quoted_amount_kobo::text as "amountKobo",dq.currency,dq.status,
        to_char(dq.quoted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "quotedAt",
        case when dq.accepted_at is null then null else to_char(dq.accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end as "acceptedAt",
        case when dq.superseded_at is null then null else to_char(dq.superseded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end as "supersededAt"
       from delivery_quotes dq join orders o on o.id=dq.order_id where o.order_reference=$1
         and ($2::timestamptz is null or (dq.quoted_at,dq.id)<($2::timestamptz,$3::uuid))
       order by dq.quoted_at desc,dq.id desc limit $4`, [reference, before?.at ?? null, before?.id ?? null, limit + 1],
    )).rows;
    if (rows.length === 0 && !before) {
      const exists = await this.db().query("select 1 from orders where order_reference=$1", [reference]);
      if (!exists.rowCount) throw new NotFoundException({ code: "ORDER_NOT_FOUND" });
    }
    const more = rows.length > limit; const data = rows.slice(0, limit); const last = data.at(-1);
    return { data, nextCursor: more && last ? Buffer.from(JSON.stringify({ at: last.quotedAt, id: last.id })).toString("base64url") : null };
  }
  async updateQuote(reference: string, quoteId: string, status: Exclude<DeliveryQuoteStatus,"quoted">, actorId: number | null, expected?: ExpectedDeliveryState, expectedStatus?: DeliveryQuoteStatus, mcpActor?: McpWriteActor) {
    if (mcpActor) assertMcpWriteScopes(mcpActor, "update_delivery_quote_status");
    return this.transaction(async client => {
      const order = await this.lockOrder(client, reference);
      if (expected) await this.assertExpectedDeliveryState(client, order, expected);
      const result = await client.query<QuoteRow>(`select id,order_id as "orderId",quoted_amount_kobo::text as "amountKobo",currency,status,notes,quoted_by as "quotedBy",quoted_at as "quotedAt",accepted_at as "acceptedAt",superseded_at as "supersededAt" from delivery_quotes where id=$1 and order_id=$2 for update`, [quoteId, order.id]);
      const quote = result.rows[0]; if (!quote) throw new NotFoundException({ code: "DELIVERY_QUOTE_NOT_FOUND" });
      if (expectedStatus !== undefined && quote.status !== expectedStatus) throw new ConflictException({ code: "DELIVERY_QUOTE_STATE_CONFLICT", currentStatus: quote.status });
      if (quote.status === status) {
        await runMcpWriteTransactionHook(mcpActor, { kind: "postgres", handle: client }, quote);
        return quote;
      }
      if (quote.status !== "quoted" || !["accepted","declined","superseded"].includes(status)) throw new ConflictException({ code: "DELIVERY_QUOTE_TRANSITION_INVALID", currentStatus: quote.status });
      if (status === "accepted") {
        const previousAccepted = await client.query<{ id: string }>("update delivery_quotes set status='superseded',superseded_at=clock_timestamp() where order_id=$1 and id<>$2 and status='accepted' returning id", [order.id, quote.id]);
        for (const prior of previousAccepted.rows) await client.query(`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'delivery_quote.status_changed','delivery_quote',$2,$3::jsonb)`,
          [actorId, prior.id, JSON.stringify({ orderReference: reference, previousStatus: "accepted", newStatus: "superseded", reason: "replacement_quote_accepted", ...(mcpActor ? mcpActorDetails(mcpActor, "update_delivery_quote_status") : {}) })]);
      }
      const saved = await client.query<QuoteRow>(`update delivery_quotes set status=($2::text)::varchar,accepted_at=case when $2::text='accepted' then clock_timestamp() else accepted_at end,superseded_at=case when $2::text='superseded' then clock_timestamp() else superseded_at end where id=$1 returning id,order_id as "orderId",quoted_amount_kobo::text as "amountKobo",currency,status,notes,quoted_by as "quotedBy",quoted_at as "quotedAt",accepted_at as "acceptedAt",superseded_at as "supersededAt"`, [quote.id,status]);
      await client.query(`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'delivery_quote.status_changed','delivery_quote',$2,$3::jsonb)`,
        [actorId, quote.id, JSON.stringify({ orderReference: reference, previousStatus: quote.status, newStatus: status, ...(mcpActor ? mcpActorDetails(mcpActor, "update_delivery_quote_status") : {}) })]);
      await runMcpWriteTransactionHook(mcpActor, { kind: "postgres", handle: client }, saved.rows[0]);
      return saved.rows[0];
    }, mcpActor);
  }
  async recordDeliveryPayment(reference: string, input: { quoteId?: string | null; status: DeliveryPaymentStatus; notes?: string | null }, actorId: number | null, expected?: ExpectedDeliveryState, mcpActor?: McpWriteActor) {
    if (mcpActor) assertMcpWriteScopes(mcpActor, "record_delivery_payment");
    return this.transaction(async client => {
      const order = await this.lockOrder(client, reference);
      if (expected) await this.assertExpectedDeliveryState(client, order, expected);
      const quoteId = input.quoteId?.toLowerCase() ?? null;
      const quoteHistory = await client.query<{ exists: boolean }>("select exists(select 1 from delivery_quotes where order_id=$1) as exists", [order.id]);
      if (!quoteId && quoteHistory.rows[0]?.exists) throw new ConflictException({ code: "DELIVERY_PAYMENT_QUOTE_REQUIRED" });
      if (quoteId) {
        const quote = await client.query<{ id: string; status: string }>("select id,status from delivery_quotes where id=$1 and order_id=$2 for share", [quoteId, order.id]);
        if (!quote.rows[0]) throw new UnprocessableEntityException({ code: "DELIVERY_QUOTE_ORDER_MISMATCH" });
        const activeQuote = (await this.deliveryProjection(client, order.id)).activeQuote;
        if (activeQuote?.id !== quoteId) throw new ConflictException({ code: "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT" });
        if (["paid","refunded"].includes(input.status) && quote.rows[0].status !== "accepted") throw new ConflictException({ code: "DELIVERY_QUOTE_NOT_ACCEPTED" });
      }
      const prior = await client.query<{ id: string; status: DeliveryPaymentStatus; quoteId: string | null }>("select id,status,quote_id as \"quoteId\" from delivery_payment_events where order_id=$1 and quote_id is not distinct from $2::uuid order by recorded_at desc,id desc limit 1 for update", [order.id, quoteId]);
      const previous = prior.rows[0];
      if (previous?.status === input.status && previous.quoteId === quoteId) {
        const unchanged = { id: previous.id, status: input.status, unchanged: true };
        await runMcpWriteTransactionHook(mcpActor, { kind: "postgres", handle: client }, unchanged);
        return unchanged;
      }
      if (!isDeliveryPaymentTransition(previous?.status ?? null, input.status)) throw new ConflictException({ code: "DELIVERY_PAYMENT_TRANSITION_INVALID", currentStatus: previous?.status ?? null });
      if (input.notes !== undefined && input.notes !== null && (typeof input.notes !== "string" || input.notes.length > 1000 || /\p{Cc}/u.test(input.notes))) throw new UnprocessableEntityException({ code: "DELIVERY_PAYMENT_NOTES_INVALID" });
      const event = await client.query<{ id: string; status: string; recordedAt: Date }>(`insert into delivery_payment_events(order_id,quote_id,status,notes,recorded_by,recorded_at) values($1,$2,$3,$4,$5,clock_timestamp()) returning id,status,recorded_at as "recordedAt"`, [order.id,quoteId,input.status,input.notes?.trim() || null,actorId]);
      await client.query(`insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'delivery_payment.recorded','delivery_payment_event',$2,$3::jsonb)`,
        [actorId,event.rows[0]!.id,JSON.stringify({ orderReference: reference, quoteId, previousStatus: previous?.status ?? null, newStatus: input.status, ...(mcpActor ? mcpActorDetails(mcpActor, "record_delivery_payment") : {}) })]);
      const result = { ...event.rows[0], unchanged: false };
      await runMcpWriteTransactionHook(mcpActor, { kind: "postgres", handle: client }, result);
      return result;
    }, mcpActor);
  }
}

function decodeFulfilmentCursor(value: string | undefined): { at: string; id: string } | undefined {
  if (value === undefined) return undefined;
  if (!value || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new BadRequestException({ code: "FULFILMENT_CURSOR_INVALID" });
  try {
    const raw = Buffer.from(value, "base64url"); if (raw.toString("base64url") !== value) throw new Error();
    const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    if (Object.keys(parsed).sort().join(",") !== "at,id" || typeof parsed.at !== "string" || !Number.isFinite(Date.parse(parsed.at)) || typeof parsed.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.id)) throw new Error();
    return { at: parsed.at, id: parsed.id };
  } catch { throw new BadRequestException({ code: "FULFILMENT_CURSOR_INVALID" }); }
}

function mcpActorDetails(actor: McpWriteActor, tool: string): Record<string, string> {
  assertMcpWriteScopes(actor, tool as McpWriteCapability);
  return { actorType: actor.kind, integrationId: actor.integrationId, clientId: actor.clientId, requestId: actor.requestId, tool, ...(actor.operationIdentity ? { operationIdentity: actor.operationIdentity } : {}) };
}
