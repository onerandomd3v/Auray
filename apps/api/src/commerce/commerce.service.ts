import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { isIP } from "node:net";
import { sql, type SQL } from "drizzle-orm";
import { normalizePhoneNumber } from "@auray/phone-number";
import { isAssignedCountryCode } from "@auray/geography/countries";
import { hasSubdivisions, normalizeSubdivisionName } from "@auray/geography/subdivisions";
import { DATABASE, type Database } from "../database/database.module.js";
import { InventoryReservationService, type InventoryTransaction } from "../inventory/inventory-reservation.service.js";
import { PolicyService, type PolicyAcceptanceInput, type PolicyTransaction } from "../policies/policy.service.js";
import { createCustomerForOrder, lockAndMatchCustomer } from "../customers/customer-identity.js";
import { CustomerAuthService, type CustomerAuthRequest } from "../customer-auth/customer-auth.service.js";

const MAX_CART_LINES = 50;
const MONEY_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const RETRYABLE_POSTGRES_CODES = new Set(["40001", "40P01", "55P03"]);
const CHECKOUT_RATE_LIMIT = 10;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ORDER_REFERENCE_PATTERN = /^[A-Za-z0-9-]{1,40}$/;

export interface CartLineInput {
  variantId: string;
  quantity: number;
}

export interface DeliveryAddressInput {
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  postalCode?: string | null;
  country: string;
}

export interface GuestDetailsInput {
  name: string;
  email: string;
  phone: string;
  whatsapp?: string;
  phoneRegion?: string;
  orderNote?: string | null;
  deliveryAddress: DeliveryAddressInput;
}

export interface CheckoutInput extends PolicyAcceptanceInput {
  items: CartLineInput[];
  customer: GuestDetailsInput;
}

export type OrderOperatorAction = "guest_order_recovery" | "guest_order_correction";
export type GuestOrderRecoveryReason = "guest_link_lost" | "guest_link_compromised" | "guest_link_unusable";
const guestOrderRecoveryReasons = new Set<GuestOrderRecoveryReason>(["guest_link_lost", "guest_link_compromised", "guest_link_unusable"]);

export interface TrustedOrderOperator {
  actorAdminId: number;
  verificationId: string;
}

export interface OrderOperatorAuthorizer {
  authorize(action: OrderOperatorAction, orderReference: string, verificationEvidence: string, reasonCode?: string): Promise<TrustedOrderOperator | null>;
}

export const DENY_ORDER_OPERATOR_AUTHORIZER = Symbol("DENY_ORDER_OPERATOR_AUTHORIZER");

interface SqlExecutor {
  execute(query: SQL): Promise<{ rows: unknown[] }>;
}

interface CatalogueSnapshot {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  size: string;
  color: string;
  priceKobo: bigint;
}

interface OrderRecord {
  id: string;
  orderReference: string;
  orderStatus: string;
  fulfilmentStatus: string;
  productTotalKobo: string;
  createdAt: Date | string;
  paymentStatus: string;
  deliveryStatus: string | null;
  items: Array<{
    productName: string;
    sku: string;
    size: string;
    color: string;
    quantity: number;
    unitPriceKobo: string;
    lineTotalKobo: string;
  }>;
}

@Injectable()
export class CommerceService {
  constructor(
    @Inject(DATABASE) private readonly database: Database | undefined,
    @Inject(InventoryReservationService) private readonly inventory: InventoryReservationService,
    @Inject(PolicyService) private readonly policies: PolicyService,
    @Inject(DENY_ORDER_OPERATOR_AUTHORIZER) private readonly operatorAuthorizer: OrderOperatorAuthorizer,
    @Inject(CustomerAuthService) private readonly customerAuth: CustomerAuthService,
  ) {}

  /** Cross-process fixed-window abuse limit; identity is hashed and rows expire after two minutes. */
  async consumeCheckoutRateLimit(clientAddress: string): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const normalizedAddress = canonicalIpAddress(clientAddress);
    const row = first(await this.query<{ requestCount: number; retryAfterSeconds: number }>(this.databaseOrThrow(),
      `with time_window as (
         select date_bin(interval '1 minute',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00') as starts_at,
                greatest(1,ceil(extract(epoch from date_bin(interval '1 minute',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00') + interval '1 minute' - statement_timestamp()))::int) as retry_after
       ), expired as (
         delete from checkout_rate_limits
         where window_started_at < date_bin(interval '1 minute',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00') - interval '2 minutes'
         returning 1
       ), counted as (
         insert into checkout_rate_limits (client_key_hash,window_started_at,request_count)
         select $1,(select starts_at from time_window),1
         where (select count(*) from expired) >= 0
         on conflict (client_key_hash,window_started_at) do update
           set request_count=checkout_rate_limits.request_count+1
         returning request_count
       )
       select counted.request_count as "requestCount",time_window.retry_after as "retryAfterSeconds"
       from counted cross join time_window`, [sha256(normalizedAddress)]));
    if (!row) throw new InternalServerErrorException();
    return { allowed: row.requestCount <= CHECKOUT_RATE_LIMIT, retryAfterSeconds: row.retryAfterSeconds };
  }

  /** Advisory cart repricing. It does not lock, reserve, or reveal stock counts. */
  async preview(input: readonly CartLineInput[]): Promise<Record<string, unknown>> {
    const lines = normalizeCart(input);
    const rows = await this.query<{
      variantId: string;
      productStatus: string;
      categoryActive: boolean;
      variantActive: boolean;
      priceKobo: string;
      onHand: number | null;
      reserved: number | null;
    }>(this.databaseOrThrow(),
      `select v.id as "variantId",p.status as "productStatus",c.is_active as "categoryActive",v.is_active as "variantActive",
              v.price_kobo::text as "priceKobo",s.on_hand as "onHand",s.reserved
       from product_variants v join products p on p.id=v.product_id
       join product_categories c on c.id=p.category_id left join variant_stock s on s.variant_id=v.id
       where v.id=any($1::uuid[])`, [lines.map((line) => line.variantId)]);
    const byId = new Map(rows.map((row) => [row.variantId.toLowerCase(), row]));
    let total = 0n;
    const items = lines.map((line, index) => {
      const row = byId.get(line.variantId.toLowerCase());
      if (!row || row.productStatus !== "published" || row.categoryActive !== true || row.variantActive !== true ||
        row.onHand === null || row.reserved === null || row.onHand - row.reserved < line.quantity) {
        throw availabilityChanged(line.variantId, index);
      }
      const unitPrice = parseMoney(row.priceKobo);
      const lineTotal = unitPrice * BigInt(line.quantity);
      total += lineTotal;
      ensureSafeMoney(lineTotal);
      return {
        variantId: line.variantId,
        quantity: line.quantity,
        unitPrice: { amountKobo: Number(unitPrice), currency: "NGN" },
        lineTotal: { amountKobo: Number(lineTotal), currency: "NGN" },
        availability: "available",
      };
    });
    ensureSafeMoney(total);
    return {
      items,
      productTotal: { amountKobo: Number(total), currency: "NGN" },
      deliveryChargeExcluded: true,
      deliveryDisclosure: "Delivery is quoted and paid separately outside this website.",
    };
  }

  /** Create one unpaid order, snapshots, and a one-time guest token atomically. */
  async checkout(idempotencyKey: string, input: CheckoutInput, customerSessionToken?: string, customerTransport?: CustomerAuthRequest): Promise<
    | { replay: true; orderReference: string }
    | { replay: false; data: Record<string, unknown> }
  > {
    if (typeof idempotencyKey !== "string" || !/^[\x21-\x7e]{1,160}$/.test(idempotencyKey)) throw new BadRequestException();
    const lines = normalizeCart(input?.items);
    validateGuest(input?.customer);
    const token = randomBytes(32).toString("base64url");
    const tokenHash = sha256(token);
    const paymentInitiationToken = randomBytes(32).toString("base64url");
    const paymentInitiationTokenHash = sha256(paymentInitiationToken);
    const result = await this.transaction(async (tx) => {
      const advisory = first(await this.query<{ acquired: boolean }>(tx,
        "select pg_try_advisory_xact_lock(hashtextextended('auray:guest-checkout:' || $1, 395397)) as acquired", [idempotencyKey]));
      if (advisory?.acquired !== true) throw new ConflictException({ code: "CHECKOUT_ALREADY_IN_PROGRESS" });

      const existing = await this.findCheckoutByKey(tx, idempotencyKey);
      if (existing) {
        if (existing.orderReference) return { replay: true as const, orderReference: existing.orderReference };
        throw new ConflictException({ code: "CHECKOUT_ALREADY_IN_PROGRESS" });
      }

      const inserted = first(await this.query<{ id: string }>(tx,
        `insert into checkout_attempts (idempotency_key,status,product_total_kobo) values ($1,'started',0)
         on conflict (idempotency_key) do nothing returning id`, [idempotencyKey]));
      if (!inserted) {
        const winner = await this.findCheckoutByKey(tx, idempotencyKey);
        if (winner?.orderReference) return { replay: true as const, orderReference: winner.orderReference };
        throw new ConflictException({ code: "CHECKOUT_ALREADY_IN_PROGRESS" });
      }

      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, inserted.id);
      const acceptedPolicy = await this.policies.validateCheckoutAcceptance(tx as PolicyTransaction, input);
      const snapshots = await this.lockCatalogueAndStock(tx, lines);
      const itemSnapshots = lines.map((line) => {
        const product = snapshots.get(line.variantId.toLowerCase());
        if (!product) throw availabilityChanged(line.variantId, lines.indexOf(line));
        const lineTotal = product.priceKobo * BigInt(line.quantity);
        ensureSafeMoney(lineTotal);
        return { ...line, product, lineTotal };
      });
      const total = itemSnapshots.reduce((sum, line) => sum + line.lineTotal, 0n);
      ensureSafeMoney(total);

      await this.query(tx,
        `update checkout_attempts set status='priced',policy_version_id=$2,product_total_kobo=$3
         where id=$1`, [inserted.id, acceptedPolicy.versionId, total.toString()]);

      const customerMatch = await lockAndMatchCustomer(async (text, values = []) => ({ rows: await this.query(tx, text, values) }), {
        name: input.customer.name, email: input.customer.email, phone: input.customer.phone,
        ...(input.customer.phoneRegion ? { phoneRegion: input.customer.phoneRegion } : {}),
      });

      const orderReference = `AUR-${randomUUID().replaceAll("-", "").toUpperCase()}`;
      const order = first(await this.query<{ id: string; createdAt: Date }>(tx,
        `insert into orders (checkout_attempt_id,order_reference,order_status,fulfilment_status,
           customer_name,customer_email,customer_phone,customer_whatsapp,customer_order_note,delivery_address,product_total_kobo,
           accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
         values ($1,$2,'pending_payment','unfulfilled',$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)
         returning id,created_at as "createdAt"`, [
          inserted.id, orderReference, input.customer.name, input.customer.email, input.customer.phone,
          input.customer.whatsapp ?? null, input.customer.orderNote ?? null,
          JSON.stringify(input.customer.deliveryAddress), total.toString(), acceptedPolicy.versionId,
          acceptedPolicy.content, acceptedPolicy.acceptedAt,
        ]));
      if (!order) throw new InternalServerErrorException();

      const customerId = customerMatch.customerId ?? await createCustomerForOrder(
        async (text, values = []) => ({ rows: await this.query(tx, text, values) }),
        { id: order.id, name: input.customer.name, email: input.customer.email, phone: input.customer.phone, whatsapp: input.customer.whatsapp ?? null },
        customerMatch.identity,
      );
      await this.query(tx, "update orders set customer_id=$2 where id=$1", [order.id, customerId]);
      await this.writeAudit(tx, null, "customer.order_associated", "order", order.id, {
        customerId,
        matchingRuleVersion: customerMatch.identity.version,
        matchReason: customerMatch.customerId ? "exact_single_match" : customerMatch.reason,
      });

      for (const line of itemSnapshots) {
        await this.query(tx,
          `insert into order_items (order_id,product_id,variant_id,product_name_snapshot,sku_snapshot,
             size_snapshot,color_snapshot,unit_price_kobo,quantity,line_total_kobo)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [
            order.id, line.product.productId, line.variantId, line.product.productName, line.product.sku,
            line.product.size, line.product.color, line.product.priceKobo.toString(), line.quantity, line.lineTotal.toString(),
          ]);
      }

      const paymentAttemptIdempotencyKey = `cod395:${order.id}`;
      const paymentAttempt = first(await this.query<{ id: string }>(tx,
        `insert into payment_attempts (order_id,idempotency_key,provider,status,amount_kobo,order_currency)
         values ($1,$2,'bachs','created',$3,'NGN') returning id`, [order.id, paymentAttemptIdempotencyKey, total.toString()]));
      if (!paymentAttempt) throw new InternalServerErrorException();
      const paymentToken = first(await this.query<{ id: string }>(tx,
        `insert into payment_initiation_tokens (payment_attempt_id,token_hash,issued_at,expires_at)
         values ($1,$2,statement_timestamp(),statement_timestamp()+interval '24 hours') returning id`,
        [paymentAttempt.id, paymentInitiationTokenHash]));
      if (!paymentToken) throw new InternalServerErrorException();
      await this.query(tx,
        `insert into payment_events (payment_attempt_id,event_type,previous_status,next_status,details)
         values ($1,'checkout_order_created',null,'created','{}'::jsonb)`, [paymentAttempt.id]);

      const tokenRow = first(await this.query<{ id: string }>(tx,
        `insert into guest_order_tokens (order_id,token_hash,issued_at,expires_at)
         values ($1,$2,statement_timestamp(),statement_timestamp()+interval '2160 hours') returning id`,
        [order.id, tokenHash]));
      if (!tokenRow) throw new InternalServerErrorException();

      await this.query(tx,
        `update checkout_attempts set status='ordered',completed_at=clock_timestamp() where id=$1`, [inserted.id]);
      await this.writeAudit(tx, null, "orders.guest_created", "order", order.id, {
        orderReference,
        checkoutAttemptId: inserted.id,
        policyVersionId: acceptedPolicy.versionId,
        itemCount: itemSnapshots.length,
        productTotalKobo: total.toString(),
      });
      await this.writeAudit(tx, null, "guest_order_token.issued", "order", order.id, { tokenRecordId: tokenRow.id });

      // The customer association is the final checkout operation. Session validity is checked
      // immediately before grant persistence and its locks remain held through transaction commit.
      if (customerTransport) {
        await this.customerAuth.grantVerifiedCheckout(
          { query: async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) => ({ rows: await this.query<T>(tx, text, values) }) },
          customerSessionToken,
          order.id,
          input.customer.email,
          customerTransport,
        );
      }

      return {
        replay: false as const,
        data: {
          orderReference,
          orderStatus: "pending_payment",
          productTotal: { amountKobo: Number(total), currency: "NGN" },
          deliveryChargeExcluded: true,
          deliveryDisclosure: "Delivery is quoted and paid separately outside this website.",
          productPayment: { status: "created" },
          guestAccessToken: token,
          paymentInitiationToken,
        },
      };
    });
    return result;
  }

  /** One-statement private projection: token validity and order data share a snapshot. */
  async guestOrder(orderReference: string, token: string): Promise<Record<string, unknown>> {
    if (!ORDER_REFERENCE_PATTERN.test(orderReference) || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw guestOrderNotFound();
    const row = first(await this.query<OrderRecord>(this.databaseOrThrow(),
      `select o.id,o.order_reference as "orderReference",o.order_status as "orderStatus",
              o.fulfilment_status as "fulfilmentStatus",o.product_total_kobo::text as "productTotalKobo",
              o.created_at as "createdAt",
              coalesce((select pa.status from payment_attempts pa where pa.order_id=o.id order by pa.created_at desc,pa.id desc limit 1),'created') as "paymentStatus",
              (select dpe.status from delivery_payment_events dpe where dpe.order_id=o.id and (
                dpe.quote_id=(select q.id from delivery_quotes q where q.order_id=o.id and q.status in ('quoted','accepted') order by q.quoted_at desc,q.id desc limit 1)
                or (dpe.quote_id is null and not exists(select 1 from delivery_quotes q where q.order_id=o.id))
              ) order by dpe.recorded_at desc,dpe.id desc limit 1) as "deliveryStatus",
              coalesce(jsonb_agg(jsonb_build_object('productName',oi.product_name_snapshot,'sku',oi.sku_snapshot,
                'size',oi.size_snapshot,'color',oi.color_snapshot,'quantity',oi.quantity,
                'unitPriceKobo',oi.unit_price_kobo::text,'lineTotalKobo',oi.line_total_kobo::text)
                order by oi.id) filter (where oi.id is not null),'[]'::jsonb) as items
       from guest_order_tokens t join orders o on o.id=t.order_id
       left join order_items oi on oi.order_id=o.id
       where o.order_reference=$1 and t.token_hash=$2 and t.revoked_at is null and t.expires_at>statement_timestamp()
       group by o.id,t.id`, [orderReference, sha256(token)]));
    if (!row) throw guestOrderNotFound();
    return {
      orderReference: row.orderReference,
      orderStatus: row.orderStatus,
      items: row.items.map((item) => ({
        productName: item.productName,
        sku: item.sku,
        size: item.size,
        color: item.color,
        quantity: item.quantity,
        unitPrice: { amountKobo: Number(parseMoney(item.unitPriceKobo)), currency: "NGN" },
        lineTotal: { amountKobo: Number(parseMoney(item.lineTotalKobo)), currency: "NGN" },
      })),
      productTotal: { amountKobo: Number(parseMoney(row.productTotalKobo)), currency: "NGN" },
      productPayment: { status: normalizePaymentStatus(row.paymentStatus) },
      deliveryPayment: row.deliveryStatus ? { status: row.deliveryStatus } : null,
      fulfilmentStatus: row.fulfilmentStatus,
      createdAt: asDate(row.createdAt).toISOString(),
    };
  }

  /** Internal only. Production callers remain blocked until recovery policy approval and handoff exist. */
  async rotateGuestOrderToken(orderReference: string, verificationEvidence: string, reasonCode: GuestOrderRecoveryReason): Promise<{ token: string; expiresAt: Date }> {
    if (!guestOrderRecoveryReasons.has(reasonCode)) throw new ForbiddenException();
    const operator = await this.authorizeOperator("guest_order_recovery", orderReference, verificationEvidence, reasonCode);
    const token = randomBytes(32).toString("base64url");
    const tokenHash = sha256(token);
    const result = await this.transaction(async (tx) => {
      const order = await this.lockOrderByReference(tx, orderReference);
      const previous = first(await this.query<{ id: string }>(tx,
        "select id from guest_order_tokens where order_id=$1 and revoked_at is null for update", [order.id]));
      if (previous) await this.query(tx,
        "update guest_order_tokens set revoked_at=clock_timestamp() where id=$1 and revoked_at is null", [previous.id]);
      const created = first(await this.query<{ id: string; expiresAt: Date }>(tx,
        `insert into guest_order_tokens (order_id,token_hash,issued_at,expires_at,replaces_token_id)
         values ($1,$2,statement_timestamp(),statement_timestamp()+interval '2160 hours',$3)
         returning id,expires_at as "expiresAt"`, [order.id, tokenHash, previous?.id ?? null]));
      if (!created) throw new InternalServerErrorException();
      await this.writeAudit(tx, operator.actorAdminId, "guest_order_token.rotated", "order", order.id, {
        previousTokenRecordId: previous?.id ?? null,
        newTokenRecordId: created.id,
        verificationId: operator.verificationId,
        reasonCode,
      });
      return { expiresAt: asDate(created.expiresAt) };
    });
    return { token, expiresAt: result.expiresAt };
  }

  /** Internal helper; it is not registered as an HTTP route. */
  async revokeGuestOrderToken(orderReference: string, verificationEvidence: string): Promise<void> {
    const operator = await this.authorizeOperator("guest_order_recovery", orderReference, verificationEvidence);
    await this.transaction(async (tx) => {
      const order = await this.lockOrderByReference(tx, orderReference);
      const active = first(await this.query<{ id: string }>(tx,
        "select id from guest_order_tokens where order_id=$1 and revoked_at is null for update", [order.id]));
      if (active) await this.query(tx,
        "update guest_order_tokens set revoked_at=clock_timestamp() where id=$1 and revoked_at is null", [active.id]);
      await this.writeAudit(tx, operator.actorAdminId, "guest_order_token.revoked", "order", order.id, {
        tokenRecordId: active?.id ?? null,
        verificationId: operator.verificationId,
      });
    });
  }

  /** Internal audited correction; financial, item, payment, fulfilment, and policy snapshots are not writable here. */
  async correctGuestOrderDetails(
    orderReference: string,
    correction: Partial<GuestDetailsInput>,
    reasonCode: string,
    verificationEvidence: string,
  ): Promise<{ changedFields: string[] }> {
    const operator = await this.authorizeOperator("guest_order_correction", orderReference, verificationEvidence);
    const changes = normalizeCorrection(correction, reasonCode);
    return this.transaction(async (tx) => {
      const order = await this.lockOrderByReference(tx, orderReference);
      const columns: Record<string, unknown> = {
        name: changes.name,
        email: changes.email,
        phone: changes.phone,
        deliveryAddress: changes.deliveryAddress,
      };
      const assignments: string[] = [];
      const values: unknown[] = [order.id];
      for (const [field, value] of Object.entries(columns)) {
        if (value === undefined) continue;
        values.push(field === "deliveryAddress" ? JSON.stringify(value) : value);
        assignments.push(`${field === "deliveryAddress" ? "delivery_address" : `customer_${field}`}=$${values.length}${field === "deliveryAddress" ? "::jsonb" : ""}`);
      }
      if (assignments.length === 0) throw new BadRequestException();
      await this.query(tx, `update orders set ${assignments.join(",")},updated_at=now() where id=$1`, values);
      const changedFields = Object.keys(columns).filter((field) => columns[field] !== undefined);
      await this.writeAudit(tx, operator.actorAdminId, "guest_order.details_corrected", "order", order.id, {
        changedFields,
        reasonCode: changes.reasonCode,
        verificationId: operator.verificationId,
      });
      return { changedFields };
    });
  }

  private async lockCatalogueAndStock(tx: InventoryTransaction, lines: CartLineInput[]): Promise<Map<string, CatalogueSnapshot>> {
    const ids = lines.map((line) => line.variantId.toLowerCase()).sort();
    const candidates = await this.query<{ id: string; productId: string }>(tx,
      `select id,product_id as "productId" from product_variants where id=any($1::uuid[]) order by id`, [ids]);
    if (candidates.length !== ids.length) {
      const known = new Set(candidates.map((row) => row.id.toLowerCase()));
      const missing = lines.find((line) => !known.has(line.variantId.toLowerCase()))!;
      throw availabilityChanged(missing.variantId, lines.indexOf(missing));
    }
    const productIds = [...new Set(candidates.map((row) => row.productId.toLowerCase()))].sort();
    const products = new Map<string, { categoryId: string; status: string; name: string; deletionState: string }>();
    for (const id of productIds) {
      const product = first(await this.query<{ id: string; categoryId: string; status: string; name: string; deletionState: string }>(tx,
        `select id,category_id as "categoryId",status,name,deletion_state as "deletionState" from products where id=$1 for share`, [id]));
      if (!product) throw availabilityChanged(lines[0]!.variantId, 0);
      products.set(id, product);
    }
    const categoryIds = [...new Set([...products.values()].map((product) => product.categoryId.toLowerCase()))].sort();
    const categories = new Map<string, boolean>();
    for (const id of categoryIds) {
      const category = first(await this.query<{ id: string; active: boolean }>(tx,
        `select id,is_active as active from product_categories where id=$1 for share`, [id]));
      if (!category) throw availabilityChanged(lines[0]!.variantId, 0);
      categories.set(id, category.active);
    }

    const snapshots = new Map<string, CatalogueSnapshot>();
    const variants = new Map<string, { id: string; productId: string; sku: string; size: string; color: string; priceKobo: string; active: boolean }>();
    for (const id of ids) {
      const variant = first(await this.query<{ id: string; productId: string; sku: string; size: string; color: string; priceKobo: string; active: boolean }>(tx,
        `select id,product_id as "productId",sku,size,color,price_kobo::text as "priceKobo",is_active as active
         from product_variants where id=$1 for share`, [id]));
      if (!variant) throw availabilityChanged(id, ids.indexOf(id));
      const product = products.get(variant.productId.toLowerCase());
      if (!product || product.deletionState !== "active" || product.status !== "published" || categories.get(product.categoryId.toLowerCase()) !== true || !variant.active) {
        throw availabilityChanged(id, lines.findIndex((line) => line.variantId.toLowerCase() === id));
      }
      variants.set(id, variant);
      snapshots.set(id, {
        id,
        productId: variant.productId,
        productName: product.name,
        sku: variant.sku,
        size: variant.size,
        color: variant.color,
        priceKobo: parseMoney(variant.priceKobo),
      });
    }
    // Keep stock locks in the same order as checkout to avoid deadlocks.
    for (const id of ids) {
      const stock = first(await this.query<{ onHand: number; reserved: number }>(tx,
        `select on_hand as "onHand",reserved from variant_stock where variant_id=$1 for update`, [id]));
      const line = lines.find((item) => item.variantId.toLowerCase() === id)!;
      if (!stock || stock.onHand - stock.reserved < line.quantity) {
        throw availabilityChanged(line.variantId, lines.indexOf(line));
      }
    }
    return snapshots;
  }

  private async findCheckoutByKey(tx: SqlExecutor, key: string): Promise<{ id: string; status: string; orderReference: string | null } | undefined> {
    return first(await this.query<{ id: string; status: string; orderReference: string | null }>(tx,
      `select ca.id,ca.status,o.order_reference as "orderReference"
       from checkout_attempts ca left join orders o on o.checkout_attempt_id=ca.id where ca.idempotency_key=$1`, [key]));
  }

  private async lockOrderByReference(tx: SqlExecutor, reference: string): Promise<{ id: string }> {
    const order = first(await this.query<{ id: string }>(tx,
      "select id from orders where order_reference=$1 for update", [reference]));
    if (!order) throw new NotFoundException();
    return order;
  }

  private async authorizeOperator(action: OrderOperatorAction, reference: string, evidence: string, reasonCode?: string): Promise<TrustedOrderOperator> {
    if (!ORDER_REFERENCE_PATTERN.test(reference) || typeof evidence !== "string" || evidence.length < 1 || evidence.length > 200) {
      throw new ForbiddenException();
    }
    const operator = await this.operatorAuthorizer.authorize(action, reference, evidence, reasonCode);
    if (!operator || !Number.isInteger(operator.actorAdminId) || operator.actorAdminId < 1 || operator.actorAdminId > 32767 ||
      !UUID_PATTERN.test(operator.verificationId)) throw new ForbiddenException();
    return operator;
  }

  private async writeAudit(
    tx: SqlExecutor,
    actorAdminId: number | null,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await this.query(tx,
      `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
       values ($1,$2,$3,$4,$5::jsonb)`, [actorAdminId, action, entityType, entityId, JSON.stringify(details)]);
  }

  private databaseOrThrow(): Database {
    if (!this.database) throw new InternalServerErrorException();
    return this.database;
  }

  private async transaction<T>(work: (tx: InventoryTransaction) => Promise<T>): Promise<T> {
    const database = this.databaseOrThrow();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await database.transaction(async (tx) => {
          await this.query(tx, "set transaction isolation level read committed");
          return work(tx as InventoryTransaction);
        });
      } catch (error) {
        if (!RETRYABLE_POSTGRES_CODES.has(postgresCode(error) ?? "") || attempt === 2) throw error;
      }
    }
    throw new InternalServerErrorException();
  }

  private async query<T>(executor: SqlExecutor, text: string, values: unknown[] = []): Promise<T[]> {
    return (await executor.execute(bindSql(text, values))).rows as T[];
  }
}

function normalizeCart(input: readonly CartLineInput[] | undefined): CartLineInput[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_CART_LINES) throw new BadRequestException();
  const seen = new Set<string>();
  return input.map((line) => {
    if (!line || typeof line !== "object" || typeof line.variantId !== "string" || !UUID_PATTERN.test(line.variantId) ||
      !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 99) throw new BadRequestException();
    const key = line.variantId.toLowerCase();
    if (seen.has(key)) throw new BadRequestException({ code: "DUPLICATE_CART_VARIANT" });
    seen.add(key);
    return { variantId: key, quantity: line.quantity };
  });
}

function validateGuest(customer: GuestDetailsInput | undefined): void {
  if (!customer || typeof customer.name !== "string" || !customer.name.trim() || customer.name.length > 240 ||
    typeof customer.email !== "string" || customer.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email) ||
    typeof customer.phone !== "string" || customer.phone.length < 5 || customer.phone.length > 40 ||
    (customer.whatsapp !== undefined && normalizeWhatsappE164(customer.whatsapp, customer.phoneRegion) === null) ||
    (customer.orderNote !== undefined && customer.orderNote !== null && (typeof customer.orderNote !== "string" || customer.orderNote.includes("\u0000") || Array.from(customer.orderNote).length > 500))) throw new BadRequestException();
  if (customer.orderNote !== undefined && customer.orderNote !== null) customer.orderNote = customer.orderNote.trim() || null;
  if (customer.whatsapp !== undefined) customer.whatsapp = normalizeWhatsappE164(customer.whatsapp, customer.phoneRegion)!;
  customer.deliveryAddress = normalizeAddress(customer.deliveryAddress);
}

export function normalizeWhatsappE164(value: string, explicitRegion?: string): string | null {
  if (typeof value !== "string" || value.length > 40 || !/^[+0-9().\s-]+$/.test(value)) return null;
  return normalizePhoneNumber(value, explicitRegion);
}

function normalizeAddress(input: DeliveryAddressInput | undefined): DeliveryAddressInput {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).some((key) => !["line1", "line2", "city", "state", "postalCode", "country"].includes(key)) ||
    !validText(input.line1, 1, 240) || !validText(input.city, 1, 120) ||
    typeof input.country !== "string" || !/^[A-Z]{2}$/.test(input.country) ||
    !(validText(input.state, 1, 120) || input.state === "" && isAssignedCountryCode(input.country) && !hasSubdivisions(input.country)) ||
    (input.line2 !== undefined && input.line2 !== null && !validText(input.line2, 0, 240)) ||
    (input.postalCode !== undefined && input.postalCode !== null && !validText(input.postalCode, 0, 24))) throw new BadRequestException();
  return {
    line1: input.line1,
    ...(input.line2 !== undefined ? { line2: input.line2 } : {}),
    city: input.city,
    state: normalizeSubdivisionName(input.country, input.state) ?? input.state,
    ...(input.postalCode !== undefined ? { postalCode: input.postalCode } : {}),
    country: input.country,
  };
}

function normalizeCorrection(input: Partial<GuestDetailsInput>, reasonCode: string): {
  name?: string; email?: string; phone?: string; deliveryAddress?: DeliveryAddressInput; reasonCode: string;
} {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).some((key) => !["name", "email", "phone", "deliveryAddress"].includes(key)) ||
    typeof reasonCode !== "string" || !/^[A-Z][A-Z0-9_]{2,79}$/.test(reasonCode)) throw new BadRequestException();
  const result: { name?: string; email?: string; phone?: string; deliveryAddress?: DeliveryAddressInput; reasonCode: string } = { reasonCode };
  if (input.name !== undefined) {
    if (!validText(input.name, 1, 240)) throw new BadRequestException();
    result.name = input.name;
  }
  if (input.email !== undefined) {
    if (typeof input.email !== "string" || input.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new BadRequestException();
    result.email = input.email;
  }
  if (input.phone !== undefined) {
    if (!validText(input.phone, 5, 40)) throw new BadRequestException();
    result.phone = input.phone;
  }
  if (input.deliveryAddress !== undefined) result.deliveryAddress = normalizeAddress(input.deliveryAddress);
  return result;
}

function validText(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.trim().length >= min && value.length <= max;
}

function parseMoney(value: string): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new InternalServerErrorException();
  const parsed = BigInt(value);
  ensureSafeMoney(parsed);
  return parsed;
}

function ensureSafeMoney(value: bigint): void {
  if (value < 0n || value > MONEY_MAX) throw new BadRequestException({ code: "TOTAL_OUT_OF_RANGE" });
}

function availabilityChanged(variantId: string, index: number): ConflictException {
  return new ConflictException({
    code: "AVAILABILITY_CHANGED",
    fieldErrors: [{ path: `items[${Math.max(0, index)}].variantId`, code: "OUT_OF_STOCK", variantId }],
  });
}

function guestOrderNotFound(): NotFoundException {
  return new NotFoundException({ code: "GUEST_ORDER_NOT_FOUND" });
}

function normalizePaymentStatus(value: string): string {
  return ["created", "pending", "succeeded", "failed", "cancelled", "disputed", "underpaid", "on_hold"].includes(value)
    ? value
    : "on_hold";
}

function first<T>(rows: T[]): T | undefined {
  return rows[0];
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function canonicalIpAddress(value: string): string {
  const family = isIP(value);
  if (family === 4) return value.split(".").map((part) => String(Number(part))).join(".");
  if (family === 6) return new URL(`http://[${value}]/`).hostname.slice(1, -1).toLowerCase();
  throw new BadRequestException();
}

function asDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new InternalServerErrorException();
  return date;
}

function postgresCode(error: unknown): string | undefined {
  const seen = new Set<object>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && typeof (current as { code?: unknown }).code === "string") {
      return (current as { code: string }).code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function bindSql(text: string, values: unknown[]): SQL {
  const result = sql.empty();
  const pattern = /\$(\d+)/g;
  let previous = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    result.append(sql.raw(text.slice(previous, match.index)));
    const value = values[Number(match[1]) - 1];
    if (value === undefined) throw new Error("Commerce SQL parameter is missing.");
    result.append(sql`${sql.param(value)}`);
    previous = match.index + match[0].length;
  }
  result.append(sql.raw(text.slice(previous)));
  return result;
}
