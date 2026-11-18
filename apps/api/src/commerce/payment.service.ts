import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { DATABASE, type Database } from "../database/database.module.js";
import { InventoryReservationService, type InventoryTransaction } from "../inventory/inventory-reservation.service.js";
import { PAYMENT_GATEWAY } from "../providers/providers.module.js";
import { ProviderError, type BachsPaymentRecord, type PaymentGateway } from "../providers/contracts.js";

const ORDER_REFERENCE_PATTERN = /^[A-Za-z0-9-]{1,40}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const RECONCILE_LEASE_SECONDS = 45;

type SqlExecutor = { execute(query: SQL): Promise<{ rows: unknown[] }> };

@Injectable()
export class PaymentService {
  constructor(
    @Inject(DATABASE) private readonly database: Database | undefined,
    @Inject(InventoryReservationService) private readonly inventory: InventoryReservationService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  async initiate(orderReference: string, rawToken: string): Promise<Record<string, unknown>> {
    if (!ORDER_REFERENCE_PATTERN.test(orderReference) || !TOKEN_PATTERN.test(rawToken)) throw new NotFoundException({ code: "PAYMENT_INITIATION_NOT_FOUND" });
    const tokenHash = sha256(rawToken);
    await this.consumePaymentInitiationRateLimit(tokenHash);
    let storefrontOrigin = "";
    const keyFingerprint = process.env.BACHS_API_KEY;
    if (!keyFingerprint) throw new ServiceUnavailableException({ code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    const scopeHash = sha256(`bachs:${process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox"}:${keyFingerprint}`);
    const dispatchLeaseToken = randomUUID();
    const intent = await this.transaction(async (tx) => {
      const linkage = first(await this.query<{ checkoutAttemptId: string; orderId: string; paymentAttemptId: string }>(tx,
        `select o.checkout_attempt_id as "checkoutAttemptId",o.id as "orderId",pa.id as "paymentAttemptId"
         from orders o join payment_attempts pa on pa.order_id=o.id
         join payment_initiation_tokens pit on pit.payment_attempt_id=pa.id
         where o.order_reference=$1 and pit.token_hash=$2 and pit.revoked_at is null and pit.expires_at>statement_timestamp()`,
        [orderReference, tokenHash]));
      if (!linkage) throw new NotFoundException({ code: "PAYMENT_INITIATION_NOT_FOUND" });

      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, linkage.checkoutAttemptId);
      const order = first(await this.query<{
        id: string; checkoutAttemptId: string; status: string; email: string; reference: string; total: string;
      }>(tx,
        `select id,checkout_attempt_id as "checkoutAttemptId",order_status as status,customer_email as email,
                order_reference as reference,product_total_kobo::text as total
         from orders where id=$1 and order_reference=$2 for update`, [linkage.orderId, orderReference]));
      const payment = first(await this.query<{
        id: string; status: string; amount: string; currency: string; idempotencyKey: string;
        sessionId: string | null; checkoutUrl: string | null; requestHash: string | null;
        scopeHash: string | null; dispatchedAt: Date | null; expiresAt: Date | null;
      }>(tx,
        `select id,status,amount_kobo::text as amount,order_currency as currency,idempotency_key as "idempotencyKey",
                provider_session_id as "sessionId",provider_checkout_url as "checkoutUrl",
                provider_request_hash as "requestHash",provider_scope_hash as "scopeHash",
                provider_request_dispatched_at as "dispatchedAt",provider_session_expires_at as "expiresAt"
         from payment_attempts where id=$1 and order_id=$2 and provider='bachs' for update`,
        [linkage.paymentAttemptId, linkage.orderId]));
      const token = first(await this.query<{ id: string }>(tx,
        `select id from payment_initiation_tokens where payment_attempt_id=$1 and token_hash=$2
           and revoked_at is null and expires_at>statement_timestamp() for update`, [linkage.paymentAttemptId, tokenHash]));
      if (!order || !payment || !token || order.checkoutAttemptId !== linkage.checkoutAttemptId) {
        throw new NotFoundException({ code: "PAYMENT_INITIATION_NOT_FOUND" });
      }
      const amountKobo = parseMoney(payment.amount);
      if (amountKobo < 10000n || payment.currency !== "NGN" || amountKobo !== parseMoney(order.total)) {
        throw new ConflictException({ code: "PAYMENT_AMOUNT_INVALID" });
      }
      if (order.status !== "pending_payment") return { kind: "closed" as const, paymentAttemptId: payment.id,
        orderId: order.id, checkoutAttemptId: order.checkoutAttemptId, orderReference: order.reference, amountKobo,
        customerEmail: order.email, idempotencyKey: payment.idempotencyKey, requestHash: "", scopeHash, status: payment.status };
      storefrontOrigin = validHttpsOrigin(process.env.AURAY_STOREFRONT_ORIGIN);
      const request = checkoutRequest(order.reference, amountKobo, order.email, payment.idempotencyKey,
        `${storefrontOrigin}/checkout/success`, `${storefrontOrigin}/checkout/cancel`);
      const requestHash = sha256(JSON.stringify(request));
      if (payment.sessionId && payment.checkoutUrl) {
        if (payment.requestHash !== requestHash || payment.scopeHash !== scopeHash) {
          throw new ConflictException({ code: "PAYMENT_INITIATION_SCOPE_CHANGED" });
        }
        return { kind: "existing" as const, paymentAttemptId: payment.id, orderId: order.id,
          checkoutAttemptId: order.checkoutAttemptId, orderReference: order.reference, amountKobo,
          customerEmail: order.email, idempotencyKey: payment.idempotencyKey, requestHash, scopeHash,
          checkoutUrl: payment.checkoutUrl, providerSessionId: payment.sessionId, expiresAt: payment.expiresAt, status: payment.status };
      }
      if (payment.status !== "created" || payment.dispatchedAt) {
        return { kind: "pending" as const, paymentAttemptId: payment.id, orderId: order.id,
          checkoutAttemptId: order.checkoutAttemptId, orderReference: order.reference, amountKobo,
          customerEmail: order.email, idempotencyKey: payment.idempotencyKey, requestHash, scopeHash, status: payment.status };
      }
      await this.inventory.reserveOrderForPaymentInTransaction(tx as InventoryTransaction, {
        checkoutAttemptId: order.checkoutAttemptId,
        orderId: order.id,
        productTotalKobo: amountKobo,
      });
      await this.query(tx,
        `update payment_attempts set status='pending',provider_amount=$2,provider_currency='NGN',
           provider_amount_unit='decimal_major',provider_request_hash=$3,provider_scope_hash=$4,
            provider_request_dispatched_at=clock_timestamp(),initiated_at=coalesce(initiated_at,clock_timestamp()),
            reconcile_lease_token=$5,reconcile_lease_until=clock_timestamp()+($6::int*interval '1 second'),
            reconcile_attempted_at=clock_timestamp(),updated_at=clock_timestamp()
         where id=$1 and status='created' and provider_request_dispatched_at is null`,
        [payment.id, decimalNgn(amountKobo), requestHash, scopeHash, dispatchLeaseToken, RECONCILE_LEASE_SECONDS]);
      await this.query(tx,
        `insert into payment_events (payment_attempt_id,event_type,previous_status,next_status,details)
         values ($1,'provider_checkout_dispatch_started','created','pending',$2::jsonb)`,
        [payment.id, JSON.stringify({ provider: "bachs", amountKobo: amountKobo.toString(), requestHash })]);
      return { kind: "dispatch" as const, paymentAttemptId: payment.id, orderId: order.id,
        checkoutAttemptId: order.checkoutAttemptId, orderReference: order.reference, amountKobo, dispatchLeaseToken,
        customerEmail: order.email, idempotencyKey: payment.idempotencyKey, requestHash, scopeHash };
    });

    if (intent.kind === "closed") return { status: intent.status ?? "closed" };
    if (intent.kind === "pending") return { status: "pending", recovery: "payment_status_inquiry" };
    if (intent.kind === "existing") return { status: intent.status ?? "pending", checkoutUrl: intent.checkoutUrl, expiresAt: intent.expiresAt?.toISOString() ?? null };

    const dispatchStillOwned = await this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, intent.checkoutAttemptId);
      const current = first(await this.query<{ allowed: boolean }>(tx,
        `select (o.order_status='pending_payment' and pa.status='pending'
          and pa.reconcile_lease_token=$3 and pa.reconcile_lease_until>clock_timestamp()) as allowed
         from orders o join payment_attempts pa on pa.order_id=o.id
         where o.id=$1 and pa.id=$2 for update of o,pa`, [intent.orderId, intent.paymentAttemptId, intent.dispatchLeaseToken]));
      return current?.allowed === true;
    });
    if (!dispatchStillOwned) {
      await this.releaseLease({ id: intent.paymentAttemptId, leaseToken: intent.dispatchLeaseToken }).catch(() => undefined);
      throw new ServiceUnavailableException({ code: "PAYMENT_OUTCOME_UNKNOWN" });
    }

    let checkout;
    try {
      checkout = await this.gateway.initiateCheckout({
        orderReference: intent.orderReference,
        amountKobo: intent.amountKobo,
        currency: "NGN",
        customerEmail: intent.customerEmail,
        idempotencyKey: intent.idempotencyKey,
        successUrl: `${storefrontOrigin}/checkout/success`,
        cancelUrl: `${storefrontOrigin}/checkout/cancel`,
      });
    } catch (error) {
      if (error instanceof ProviderError && error.kind === "retryable" && error.code === "IDEMPOTENCY_IN_PROGRESS") {
        try {
          checkout = await this.gateway.initiateCheckout({
            orderReference: intent.orderReference, amountKobo: intent.amountKobo, currency: "NGN",
            customerEmail: intent.customerEmail, idempotencyKey: intent.idempotencyKey,
            successUrl: `${storefrontOrigin}/checkout/success`, cancelUrl: `${storefrontOrigin}/checkout/cancel`,
          });
        } catch {
          await this.releaseLease({ id: intent.paymentAttemptId, leaseToken: intent.dispatchLeaseToken }).catch(() => undefined);
          throw new ServiceUnavailableException({ code: "PAYMENT_OUTCOME_UNKNOWN" });
        }
      } else {
        if (error instanceof ProviderError && ["configuration", "permission", "validation"].includes(error.kind)) {
          await this.closeRejectedInitiation(intent, error.kind);
          await this.releaseLease({ id: intent.paymentAttemptId, leaseToken: intent.dispatchLeaseToken }).catch(() => undefined);
          throw new ServiceUnavailableException({ code: "PAYMENT_PROVIDER_UNAVAILABLE" });
        }
        await this.releaseLease({ id: intent.paymentAttemptId, leaseToken: intent.dispatchLeaseToken }).catch(() => undefined);
        throw new ServiceUnavailableException({ code: "PAYMENT_OUTCOME_UNKNOWN" });
      }
    }
    const checkoutAvailable = await this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, intent.checkoutAttemptId);
      const current = first(await this.query<{ status: string; orderStatus: string; leaseToken: string | null; leaseValid: boolean }>(tx,
        `select pa.status,o.order_status as "orderStatus",pa.reconcile_lease_token as "leaseToken",
                (pa.reconcile_lease_until>clock_timestamp()) as "leaseValid"
         from payment_attempts pa join orders o on o.id=pa.order_id
         where pa.id=$1 and o.id=$2 for update of o,pa`, [intent.paymentAttemptId, intent.orderId]));
      const updated = await this.query<{ id: string }>(tx,
        `update payment_attempts set provider_session_id=$2,provider_checkout_url=$3,
           provider_session_expires_at=$4,reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp()
         where id=$1 and provider_request_hash=$5 and provider_scope_hash=$6
           and status='pending' and reconcile_lease_token=$7 and reconcile_lease_until>clock_timestamp()
           and (provider_session_id is null or provider_session_id=$2) returning id`,
        [intent.paymentAttemptId, checkout.providerSessionId, checkout.checkoutUrl, checkout.expiresAt,
          intent.requestHash, intent.scopeHash, intent.dispatchLeaseToken]);
      if (updated.length === 0) {
        const quarantined = await this.query<{ id: string }>(tx,
          `update payment_attempts set status='on_hold',provider_session_id=$2,provider_checkout_url=$3,
             provider_session_expires_at=$4,confirmed_at=null,reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp()
           where id=$1 and provider_request_hash=$5 and provider_scope_hash=$6
             and status in ('pending','on_hold','failed','cancelled')
             and (provider_session_id is null or provider_session_id=$2)
             and (reconcile_lease_token is null or reconcile_lease_until<clock_timestamp() or reconcile_lease_token=$7) returning id`,
          [intent.paymentAttemptId, checkout.providerSessionId, checkout.checkoutUrl, checkout.expiresAt,
            intent.requestHash, intent.scopeHash, intent.dispatchLeaseToken]);
        if (quarantined.length !== 1) throw new ConflictException({ code: "PAYMENT_SESSION_BINDING_CONFLICT" });
        await this.query(tx,
          "update orders set order_status='on_hold',updated_at=clock_timestamp() where id=$1 and order_status in ('pending_payment','cancelled','on_hold')",
          [intent.orderId]);
        await this.enqueueOrderStatusEmail(tx, intent.orderId, "on_hold");
        await this.writePaymentEvent(tx, intent.paymentAttemptId, current?.status ?? "unknown", "on_hold",
          "provider_session_arrived_after_dispatch_fence", { checkoutId: checkout.providerSessionId });
        await this.query(tx,
          `insert into audit_events (action,entity_type,entity_id,details)
           values ('payments.session_arrived_after_dispatch_fence','payment_attempt',$1,$2::jsonb)`,
          [intent.paymentAttemptId, JSON.stringify({ orderReference: intent.orderReference, checkoutId: checkout.providerSessionId })]);
      }
      await this.query(tx,
        `update provider_webhook_events set payment_attempt_id=$2,processing_status='processing'
         where provider='bachs' and provider_session_id=$1 and payment_attempt_id is null
           and processing_status='received' and (provider_order_reference is null or provider_order_reference=$3)`,
        [checkout.providerSessionId, intent.paymentAttemptId, intent.orderReference]);
      return updated.length === 1 && current?.status === "pending" && current.orderStatus === "pending_payment" &&
        current.leaseToken === intent.dispatchLeaseToken && current.leaseValid;
    });
    if (!checkoutAvailable) throw new ServiceUnavailableException({ code: "PAYMENT_OUTCOME_UNKNOWN" });
    return { status: "pending", checkoutUrl: checkout.checkoutUrl, expiresAt: checkout.expiresAt?.toISOString() ?? null };
  }

  async reconcilePending(limit = 50): Promise<{ scanned: number; succeeded: number; held: number; closed: number }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ConflictException();
    await this.associateBoundWebhookEvents();
    await this.adoptVerifiedWebhookSessions();
    let succeeded = 0; let held = 0; let closed = 0; let scanned = 0;
    const visited = new Set<string>();
    for (let index = 0; index < limit; index += 1) {
      const leaseToken = randomUUID();
      const leased = await this.transaction(async (tx) => this.query<{
      id: string; checkoutAttemptId: string; orderId: string; reference: string; amount: string; status: string;
      sessionId: string; leaseToken: string;
    }>(tx,
      `with candidates as (
         select pa.id from payment_attempts pa
         where pa.provider='bachs' and pa.provider_session_id is not null
           and (pa.status in ('pending','underpaid') or (pa.status='on_hold' and (
             (pa.confirmed_at is null and (pa.provider_reference is null or pa.provider_amount_paid is null or
               (select pe.event_type || ':' || (pe.details->>'status') from payment_events pe
                 where pe.payment_attempt_id=pa.id order by pe.recorded_at desc,pe.id desc limit 1)
                 in ('provider_payment_mismatch:processing','provider_payment_mismatch:pending','provider_payment_mismatch:authorized')
             )) or exists (
             select 1 from provider_webhook_events e where e.payment_attempt_id=pa.id and e.provider='bachs'
               and e.event_type='collection.succeeded' and e.processing_status in ('received','processing')
           ))) or (pa.status in ('cancelled','failed') and exists (
             select 1 from provider_webhook_events e where e.payment_attempt_id=pa.id
               and e.event_type='collection.succeeded' and e.processing_status in ('received','processing')
           )))
           and not (pa.id=any($4::uuid[]))
           and (pa.reconcile_lease_until is null or pa.reconcile_lease_until<clock_timestamp())
         order by coalesce(pa.reconcile_attempted_at,pa.created_at),pa.created_at,pa.id for update skip locked limit $1
       )
       update payment_attempts pa set reconcile_lease_token=$2,
         reconcile_lease_until=clock_timestamp()+($3::int * interval '1 second'),
         reconcile_attempted_at=clock_timestamp(),updated_at=clock_timestamp()
       from candidates c join orders o on true
       where pa.id=c.id and o.id=pa.order_id
         returning pa.id,pa.status,pa.order_id as "orderId",o.checkout_attempt_id as "checkoutAttemptId",
         o.order_reference as reference,pa.amount_kobo::text as amount,pa.provider_session_id as "sessionId",
         pa.reconcile_lease_token as "leaseToken"`, [1, leaseToken, RECONCILE_LEASE_SECONDS, [...visited]]));
      const attempt = leased[0];
      if (!attempt) break;
      visited.add(attempt.id);
      scanned += 1;
      try {
        const session = await this.gateway.getCheckoutSession(attempt.sessionId);
        const exactSession = session.checkoutId === attempt.sessionId && session.reference === attempt.reference &&
          session.amount === decimalNgn(parseMoney(attempt.amount)) && session.currency === "NGN";
        if (!exactSession) {
          await this.hold(attempt, "provider_checkout_mismatch"); held += 1; continue;
        }
        const checkoutStatus = session.status.toLowerCase();
        const terminalCheckout = ["expired", "cancelled", "canceled"].includes(checkoutStatus);
        if (session.chargeId) {
          const payment = await this.gateway.getPayment(session.chargeId);
          const exactCharge = payment.paymentId === session.chargeId && payment.checkoutId === attempt.sessionId;
          if (!exactCharge) { await this.hold(attempt, "provider_payment_identity_mismatch", payment); held += 1; continue; }
          const exactPayment = session.paymentStatus.toLowerCase() === "succeeded" && payment.paymentId === session.chargeId && payment.checkoutId === attempt.sessionId &&
            payment.status.toLowerCase() === "succeeded" && payment.currency === "NGN" &&
            session.chargeStatus?.toLowerCase() === "succeeded" && session.chargeCurrency === "NGN" &&
            session.chargeAmount === payment.amountPaid && validPaidAmount(payment, parseMoney(attempt.amount));
          if (exactPayment) {
            const outcome = await this.confirmSuccess(attempt, payment);
            if (outcome === "succeeded") succeeded += 1;
            else if (outcome === "held") held += 1;
            continue;
          }
          const noFundCollectionStates = ["failed", "cancelled", "canceled", "expired"];
          const noPaymentCheckoutStates = [...noFundCollectionStates, "none", "unpaid", "requires_payment_method"];
          const terminalNoFunds = terminalCheckout && noFundCollectionStates.includes(payment.status.toLowerCase()) &&
            session.paymentStatus.toLowerCase() !== "succeeded" && noPaymentCheckoutStates.includes(session.paymentStatus.toLowerCase()) &&
            session.chargeStatus?.toLowerCase() === payment.status.toLowerCase() && session.chargeAmount === payment.amountPaid &&
            session.chargeCurrency === payment.currency && payment.currency === "NGN" && parseDecimalNgn(payment.amountPaid) === 0n;
          if (terminalNoFunds) {
            if (attempt.status === "cancelled") await this.finishCancelledAttempt(attempt);
            else if (await this.closeExpired(attempt)) closed += 1;
            else held += 1;
            continue;
          }
          const nonterminalNoFunds = !terminalCheckout && ["failed", "cancelled", "canceled", "expired"].includes(payment.status.toLowerCase()) &&
            payment.currency === "NGN" && parseDecimalNgn(payment.amountPaid) === 0n;
          if (nonterminalNoFunds && session.paymentStatus.toLowerCase() !== "succeeded") {
            await this.releaseLease(attempt);
            continue;
          }
          await this.hold(attempt, "provider_payment_mismatch", payment); held += 1; continue;
        }
        if (session.paymentStatus.toLowerCase() === "underpaid") {
          await this.hold(attempt, "provider_underpaid"); held += 1; continue;
        }
        if (session.paymentStatus.toLowerCase() === "succeeded") {
          await this.hold(attempt, "provider_success_missing_charge"); held += 1; continue;
        }
        if (terminalCheckout &&
          ["failed", "cancelled", "canceled", "expired", "none", "unpaid", "requires_payment_method"].includes(session.paymentStatus.toLowerCase())) {
          if (attempt.status === "cancelled") await this.finishCancelledAttempt(attempt);
          else if (await this.closeExpired(attempt)) closed += 1;
          else held += 1;
          continue;
        }
        await this.releaseLease(attempt);
      } catch {
        await this.releaseLease(attempt).catch(() => undefined);
        held += 1;
      }
    }
    return { scanned, succeeded, held, closed };
  }

  async listAmbiguousInitiations(minAgeSeconds = 600, limit = 100): Promise<Array<{ paymentAttemptId: string; orderReference: string; dispatchedAt: Date }>> {
    if (!Number.isInteger(minAgeSeconds) || minAgeSeconds < 0 || minAgeSeconds > 31_536_000 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100) throw new ConflictException();
    return this.query(this.databaseOrThrow(),
      `select pa.id as "paymentAttemptId",o.order_reference as "orderReference",
              pa.provider_request_dispatched_at as "dispatchedAt"
       from payment_attempts pa join orders o on o.id=pa.order_id
        where pa.provider='bachs' and pa.provider_session_id is null and pa.provider_request_dispatched_at is not null
         and pa.provider_request_dispatched_at<=clock_timestamp()-($1::int*interval '1 second')
          and (pa.status in ('pending','underpaid','on_hold') and o.order_status in ('pending_payment','on_hold')
            or pa.status='failed' and o.order_status='cancelled' and exists (
              select 1 from provider_webhook_events e where e.payment_attempt_id=pa.id and e.provider='bachs'
                and e.event_type='collection.succeeded' and e.processing_status in ('received','processing')
            ))
       order by pa.provider_request_dispatched_at,pa.created_at,pa.id limit $2`, [minAgeSeconds, limit]);
  }

  async receiveWebhook(rawBody: Buffer, signature: string | undefined, timestamp: string | undefined): Promise<{ accepted: true; duplicate: boolean }> {
    if (!this.gateway.verifyWebhook(rawBody, signature, timestamp)) throw new NotFoundException({ code: "WEBHOOK_NOT_FOUND" });
    let payload: unknown;
    try { payload = JSON.parse(rawBody.toString("utf8")) as unknown; } catch { throw new ConflictException({ code: "WEBHOOK_INVALID" }); }
    const event = this.gateway.normalizePaymentEvent(payload);
    if (!event.eventId || !event.type) throw new ConflictException({ code: "WEBHOOK_INVALID" });
    const hash = sha256(rawBody);
    const inserted = await this.transaction(async (tx) => {
      const bySession = event.providerSessionId
        ? first(await this.query<{ id: string; orderId: string; checkoutAttemptId: string; reference: string; sessionId: string | null }>(tx,
          `select pa.id,pa.order_id as "orderId",o.checkout_attempt_id as "checkoutAttemptId",o.order_reference as reference,
                  pa.provider_session_id as "sessionId"
           from payment_attempts pa join orders o on o.id=pa.order_id
           where pa.provider='bachs' and pa.provider_session_id=$1`, [event.providerSessionId]))
        : undefined;
      const byReference = !bySession && event.orderReference
        ? first(await this.query<{ id: string; orderId: string; checkoutAttemptId: string; reference: string; sessionId: string | null }>(tx,
          `select pa.id,pa.order_id as "orderId",o.checkout_attempt_id as "checkoutAttemptId",o.order_reference as reference,
                  pa.provider_session_id as "sessionId"
           from payment_attempts pa join orders o on o.id=pa.order_id
           where pa.provider='bachs' and o.order_reference=$1`, [event.orderReference]))
        : undefined;
      const linkage = bySession ?? byReference;
      let paymentAttemptId: string | null = null;
      if (linkage && (!event.orderReference || event.orderReference === linkage.reference)) {
        await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, linkage.checkoutAttemptId);
        await this.query(tx, "select id from orders where id=$1 for update", [linkage.orderId]);
        const locked = first(await this.query<{ id: string; sessionId: string | null }>(tx,
          "select id,provider_session_id as \"sessionId\" from payment_attempts where id=$1 and provider='bachs' for update", [linkage.id]));
        if (locked && (!event.providerSessionId || locked.sessionId === event.providerSessionId)) {
          paymentAttemptId = locked.id;
        }
      }
      return this.query<{ id: string }>(tx,
        `insert into provider_webhook_events (provider,provider_event_id,event_type,payload_sha256,signature_verified_at,
           processing_status,provider_session_id,provider_charge_id,provider_order_reference,payment_attempt_id)
         values ('bachs',$1,$2,$3,clock_timestamp(),'received',$4,$5,$6,$7)
         on conflict (provider,provider_event_id) do nothing returning id`,
        [event.eventId, event.type, hash, event.providerSessionId ?? null, event.chargeId ?? null,
          event.orderReference ?? null, paymentAttemptId]);
    });
    return { accepted: true, duplicate: inserted.length === 0 };
  }

  /** Explicit operator recovery: bind a session independently verified in Bachs request logs/support. */
  async adoptKnownSession(orderReference: string, providerSessionId: string, evidenceRef: string): Promise<{ adopted: boolean }> {
    if (!ORDER_REFERENCE_PATTERN.test(orderReference) || !/^[A-Za-z0-9_-]{1,128}$/.test(providerSessionId) ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(evidenceRef)) throw new NotFoundException();
    const apiKey = process.env.BACHS_API_KEY;
    if (!apiKey) throw new ServiceUnavailableException({ code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    const scopeHash = sha256(`bachs:${process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox"}:${apiKey}`);
    const candidate = first(await this.query<{
      id: string; orderId: string; checkoutAttemptId: string; reference: string; amount: string;
      status: string; sessionId: string | null; scopeHash: string | null; dispatchedAt: Date | null;
    }>(this.databaseOrThrow(),
      `select pa.id,pa.order_id as "orderId",o.checkout_attempt_id as "checkoutAttemptId",
              o.order_reference as reference,pa.amount_kobo::text as amount,pa.status,
              pa.provider_session_id as "sessionId",pa.provider_scope_hash as "scopeHash",
              pa.provider_request_dispatched_at as "dispatchedAt"
       from payment_attempts pa join orders o on o.id=pa.order_id
       where pa.provider='bachs' and o.order_reference=$1`, [orderReference]));
    if (!candidate || !candidate.dispatchedAt || candidate.scopeHash !== scopeHash ||
      !["pending", "underpaid", "on_hold"].includes(candidate.status) ||
      (candidate.sessionId !== null && candidate.sessionId !== providerSessionId)) throw new ConflictException({ code: "PAYMENT_SESSION_ADOPTION_NOT_ALLOWED" });
    const session = await this.gateway.getCheckoutSession(providerSessionId);
    if (session.checkoutId !== providerSessionId || session.reference !== orderReference ||
      session.amount !== decimalNgn(parseMoney(candidate.amount)) || session.currency !== "NGN") {
      throw new ConflictException({ code: "PAYMENT_SESSION_ADOPTION_MISMATCH" });
    }
    return this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, candidate.checkoutAttemptId);
      await this.query(tx, "select id from orders where id=$1 for update", [candidate.orderId]);
      const adopted = await this.query<{ id: string }>(tx,
        `update payment_attempts set provider_session_id=$2,updated_at=clock_timestamp()
         where id=$1 and provider='bachs' and provider_request_dispatched_at is not null
           and provider_scope_hash=$3 and status in ('pending','underpaid','on_hold')
           and (provider_session_id is null or provider_session_id=$2)
           and (reconcile_lease_token is null or reconcile_lease_until<clock_timestamp()) returning id`,
        [candidate.id, providerSessionId, scopeHash]);
      if (adopted.length !== 1) throw new ConflictException({ code: "PAYMENT_SESSION_ADOPTION_NOT_ALLOWED" });
      await this.query(tx,
        `insert into payment_events (payment_attempt_id,event_type,previous_status,next_status,details)
         values ($1,'provider_session_operator_adopted',$2,$2,$3::jsonb)`,
        [candidate.id, candidate.status, JSON.stringify({ providerSessionId, evidenceSource: "bachs_request_logs_or_support", evidenceRef })]);
      await this.query(tx,
        `insert into audit_events (action,entity_type,entity_id,details)
         values ('payments.provider_session_adopted','payment_attempt',$1,$2::jsonb)`,
        [candidate.id, JSON.stringify({ providerSessionId, orderReference, evidenceSource: "bachs_request_logs_or_support", evidenceRef })]);
      return { adopted: true };
    });
  }

  /** Retry the original POST only after an operator checked Bachs logs and confirmed no effect. */
  async retryVerifiedNoEffect(orderReference: string, evidenceRef: string): Promise<{ providerSessionId: string }> {
    if (!ORDER_REFERENCE_PATTERN.test(orderReference) || !/^[A-Za-z0-9_-]{1,80}$/.test(evidenceRef)) throw new ConflictException({ code: "PAYMENT_RECOVERY_EVIDENCE_INVALID" });
    const apiKey = process.env.BACHS_API_KEY;
    if (!apiKey) throw new ServiceUnavailableException({ code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    const scopeHash = sha256(`bachs:${process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox"}:${apiKey}`);
    const storefrontOrigin = validHttpsOrigin(process.env.AURAY_STOREFRONT_ORIGIN);
    const leaseToken = randomUUID();
    const intent = await this.transaction(async (tx) => {
      const checkoutAttempt = first(await this.query<{ checkoutAttemptId: string }>(tx,
        `select o.checkout_attempt_id as "checkoutAttemptId" from orders o join payment_attempts pa on pa.order_id=o.id
         where o.order_reference=$1 and pa.provider='bachs'`, [orderReference]));
      if (!checkoutAttempt) throw new ConflictException({ code: "PAYMENT_RECOVERY_NOT_ALLOWED" });
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, checkoutAttempt.checkoutAttemptId);
      const candidate = first(await this.query<{
        id: string; orderId: string; checkoutAttemptId: string; status: string; amount: string; email: string;
        idempotencyKey: string; requestHash: string | null; scopeHash: string | null; sessionId: string | null;
        providerReference: string | null;
      }>(tx,
        `select pa.id,o.id as "orderId",o.checkout_attempt_id as "checkoutAttemptId",pa.status,
                pa.amount_kobo::text as amount,o.customer_email as email,pa.idempotency_key as "idempotencyKey",
                pa.provider_request_hash as "requestHash",pa.provider_scope_hash as "scopeHash",
                pa.provider_session_id as "sessionId",pa.provider_reference as "providerReference"
         from orders o join payment_attempts pa on pa.order_id=o.id
         where o.order_reference=$1 and pa.provider='bachs' and o.order_status='pending_payment'
           and pa.status in ('pending','on_hold') and pa.provider_session_id is null
           and pa.provider_reference is null and pa.provider_request_dispatched_at>=clock_timestamp()-interval '23 hours'
           and (pa.reconcile_lease_until is null or pa.reconcile_lease_until<clock_timestamp())
           and not exists (select 1 from provider_webhook_events e where e.provider='bachs'
             and e.processing_status in ('received','processing')
             and (e.payment_attempt_id=pa.id or e.provider_order_reference=o.order_reference))
         for update of o,pa`, [orderReference]));
      if (!candidate || candidate.checkoutAttemptId !== checkoutAttempt.checkoutAttemptId || candidate.scopeHash !== scopeHash ||
        candidate.sessionId !== null || !candidate.requestHash) throw new ConflictException({ code: "PAYMENT_RECOVERY_NOT_ALLOWED" });
      const amountKobo = parseMoney(candidate.amount);
      const request = checkoutRequest(orderReference, amountKobo, candidate.email, candidate.idempotencyKey,
        `${storefrontOrigin}/checkout/success`, `${storefrontOrigin}/checkout/cancel`);
      const requestHash = sha256(JSON.stringify(request));
      if (requestHash !== candidate.requestHash) throw new ConflictException({ code: "PAYMENT_INITIATION_SCOPE_CHANGED" });
      const claimed = await this.query<{ id: string }>(tx,
        `update payment_attempts set reconcile_lease_token=$2,reconcile_lease_until=clock_timestamp()+($3::int*interval '1 second'),
           reconcile_attempted_at=clock_timestamp(),updated_at=clock_timestamp()
          where id=$1 and provider_session_id is null
            and (reconcile_lease_token is null or reconcile_lease_until<clock_timestamp()) returning id`,
        [candidate.id, leaseToken, RECONCILE_LEASE_SECONDS]);
      if (claimed.length !== 1) throw new ConflictException({ code: "PAYMENT_RECOVERY_NOT_ALLOWED" });
      await this.writePaymentEvent(tx, candidate.id, candidate.status, candidate.status, "provider_ambiguous_retry_authorized", {
        evidenceSource: "bachs_request_logs_or_support", evidenceRef,
      });
      await this.query(tx,
        `insert into audit_events (action,entity_type,entity_id,details)
         values ('payments.ambiguous_retry_authorized','payment_attempt',$1,$2::jsonb)`,
        [candidate.id, JSON.stringify({ orderReference, evidenceSource: "bachs_request_logs_or_support", evidenceRef })]);
      return { ...candidate, amountKobo, requestHash, leaseToken };
    });

    let checkout;
    try {
      checkout = await this.gateway.initiateCheckout({
        orderReference, amountKobo: intent.amountKobo, currency: "NGN", customerEmail: intent.email,
        idempotencyKey: intent.idempotencyKey, successUrl: `${storefrontOrigin}/checkout/success`,
        cancelUrl: `${storefrontOrigin}/checkout/cancel`,
      });
    } catch {
      await this.releaseLease({ id: intent.id, leaseToken }).catch(() => undefined);
      throw new ServiceUnavailableException({ code: "PAYMENT_OUTCOME_UNKNOWN" });
    }
    const sessionAvailable = await this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, intent.checkoutAttemptId);
      const order = first(await this.query<{ status: string }>(tx,
        "select order_status as status from orders where id=$1 for update", [intent.orderId]));
      const current = first(await this.query<{ status: string; leaseToken: string | null; leaseValid: boolean }>(tx,
        "select status,reconcile_lease_token as \"leaseToken\",(reconcile_lease_until>clock_timestamp()) as \"leaseValid\" from payment_attempts where id=$1 for update", [intent.id]));
      const persisted = await this.query<{ id: string }>(tx,
        `update payment_attempts set provider_session_id=$2,provider_checkout_url=$3,provider_session_expires_at=$4,
           reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp()
         where id=$1 and provider_session_id is null and provider_request_hash=$5 and provider_scope_hash=$6
           and status in ('pending','on_hold') and reconcile_lease_token=$7 and reconcile_lease_until>clock_timestamp()
           and (provider_session_id is null or provider_session_id=$2) returning id`,
        [intent.id, checkout.providerSessionId, checkout.checkoutUrl, checkout.expiresAt, intent.requestHash, scopeHash, intent.leaseToken]);
      if (persisted.length !== 1) {
        const quarantined = await this.query<{ id: string }>(tx,
          `update payment_attempts set status='on_hold',provider_session_id=$2,provider_checkout_url=$3,
             provider_session_expires_at=$4,confirmed_at=null,reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp()
           where id=$1 and provider_session_id is null and provider_request_hash=$5 and provider_scope_hash=$6
             and status in ('pending','on_hold','failed','cancelled')
             and (reconcile_lease_token is null or reconcile_lease_until<clock_timestamp() or reconcile_lease_token=$7)
           returning id`,
          [intent.id, checkout.providerSessionId, checkout.checkoutUrl, checkout.expiresAt, intent.requestHash, scopeHash, intent.leaseToken]);
        if (quarantined.length !== 1) throw new ConflictException({ code: "PAYMENT_SESSION_BINDING_CONFLICT" });
        await this.query(tx,
          "update orders set order_status='on_hold',updated_at=clock_timestamp() where id=$1 and order_status in ('pending_payment','cancelled','on_hold')",
          [intent.orderId]);
        await this.enqueueOrderStatusEmail(tx, intent.orderId, "on_hold");
        await this.writePaymentEvent(tx, intent.id, current?.status ?? "unknown", "on_hold",
          "provider_retry_session_arrived_after_dispatch_fence", { checkoutId: checkout.providerSessionId, evidenceRef });
        await this.query(tx,
          `insert into audit_events (action,entity_type,entity_id,details)
           values ('payments.retry_session_arrived_after_dispatch_fence','payment_attempt',$1,$2::jsonb)`,
          [intent.id, JSON.stringify({ orderReference, checkoutId: checkout.providerSessionId, evidenceRef })]);
      }
      await this.query(tx,
        `update provider_webhook_events set payment_attempt_id=$2,processing_status='processing'
         where provider='bachs' and provider_session_id=$1 and payment_attempt_id is null
           and processing_status='received' and (provider_order_reference is null or provider_order_reference=$3)`,
        [checkout.providerSessionId, intent.id, orderReference]);
      if (persisted.length === 1) {
        await this.writePaymentEvent(tx, intent.id, intent.status, intent.status, "provider_ambiguous_retry_session_bound", {
          checkoutId: checkout.providerSessionId, evidenceRef,
        });
      }
      return persisted.length === 1 && current?.leaseToken === intent.leaseToken && current.leaseValid === true &&
        ["pending_payment","on_hold"].includes(order?.status ?? "");
    });
    if (!sessionAvailable) throw new ServiceUnavailableException({ code: "PAYMENT_OUTCOME_UNKNOWN" });
    return { providerSessionId: checkout.providerSessionId };
  }

  /** Close a no-session attempt only when an operator has authoritative provider evidence. */
  async resolveVerifiedNoSession(orderReference: string, evidenceRef: string): Promise<{ closed: true }> {
    if (!ORDER_REFERENCE_PATTERN.test(orderReference) || !/^[A-Za-z0-9_-]{1,80}$/.test(evidenceRef)) throw new ConflictException({ code: "PAYMENT_RECOVERY_EVIDENCE_INVALID" });
    const apiKey = process.env.BACHS_API_KEY;
    if (!apiKey) throw new ServiceUnavailableException({ code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    const scopeHash = sha256(`bachs:${process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox"}:${apiKey}`);
    await this.transaction(async (tx) => {
      const linkage = first(await this.query<{ checkoutAttemptId: string; orderId: string }>(tx,
        `select o.checkout_attempt_id as "checkoutAttemptId",o.id as "orderId" from orders o
         join payment_attempts pa on pa.order_id=o.id where o.order_reference=$1 and pa.provider='bachs'`, [orderReference]));
      if (!linkage) throw new ConflictException({ code: "PAYMENT_RECOVERY_NOT_ALLOWED" });
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, linkage.checkoutAttemptId);
      const attempt = first(await this.query<{ id: string; status: string; leaseToken: string | null }>(tx,
        `select pa.id,pa.status,pa.reconcile_lease_token as "leaseToken" from payment_attempts pa
         join orders o on o.id=pa.order_id where o.id=$1 and o.order_reference=$2 and pa.provider='bachs'
           and pa.provider_session_id is null and pa.provider_reference is null and pa.provider_request_dispatched_at is not null
           and pa.provider_scope_hash=$3 and pa.status in ('pending','on_hold')
           and (pa.reconcile_lease_until is null or pa.reconcile_lease_until<clock_timestamp())
           and not exists (select 1 from provider_webhook_events e where e.provider='bachs'
             and e.processing_status in ('received','processing')
             and (e.payment_attempt_id=pa.id or e.provider_order_reference=o.order_reference)) for update of o,pa`,
        [linkage.orderId, orderReference, scopeHash]));
      if (!attempt) throw new ConflictException({ code: "PAYMENT_RECOVERY_NOT_ALLOWED" });
      const failed = await this.query<{ id: string }>(tx,
        `update payment_attempts set status='failed',confirmed_at=clock_timestamp(),reconcile_lease_token=null,
           reconcile_lease_until=null,updated_at=clock_timestamp()
         where id=$1 and provider_session_id is null and provider_reference is null and status in ('pending','on_hold') returning id`,
        [attempt.id]);
      if (failed.length !== 1) throw new ConflictException({ code: "PAYMENT_RECOVERY_NOT_ALLOWED" });
      await this.query(tx, "update checkout_attempts set status='failed' where id=$1 and status='ordered'", [linkage.checkoutAttemptId]);
      await this.query(tx, "update orders set order_status='cancelled',updated_at=clock_timestamp() where id=$1 and order_status in ('pending_payment','on_hold')", [linkage.orderId]);
      await this.enqueueOrderStatusEmail(tx, linkage.orderId, "cancelled");
      await this.inventory.releaseAfterPaymentFailureInTransaction(tx as InventoryTransaction, linkage.checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: [attempt.id],
      });
      await this.writePaymentEvent(tx, attempt.id, attempt.status, "failed", "provider_no_session_operator_confirmed", {
        evidenceSource: "bachs_request_logs_or_support", evidenceRef,
      });
      await this.query(tx,
        `insert into audit_events (action,entity_type,entity_id,details)
         values ('payments.no_session_operator_confirmed','payment_attempt',$1,$2::jsonb)`,
        [attempt.id, JSON.stringify({ orderReference, evidenceSource: "bachs_request_logs_or_support", evidenceRef })]);
    });
    return { closed: true };
  }

  private async adoptVerifiedWebhookSessions(): Promise<void> {
    const apiKey = process.env.BACHS_API_KEY;
    if (!apiKey) return;
    const scopeHash = sha256(`bachs:${process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox"}:${apiKey}`);
    const candidates = await this.query<{
      webhookEventId: string; sessionId: string; reference: string; attemptId: string;
      orderId: string; checkoutAttemptId: string; amount: string;
    }>(this.databaseOrThrow(),
      `select e.id as "webhookEventId",e.provider_session_id as "sessionId",e.provider_order_reference as reference,
              pa.id as "attemptId",pa.order_id as "orderId",o.checkout_attempt_id as "checkoutAttemptId",
              pa.amount_kobo::text as amount
       from provider_webhook_events e
       join orders o on o.order_reference=e.provider_order_reference
       join payment_attempts pa on pa.order_id=o.id and pa.provider='bachs'
       where e.provider='bachs' and e.processing_status='received' and e.provider_session_id is not null
         and e.provider_order_reference is not null and pa.provider_session_id is null
         and pa.provider_request_dispatched_at is not null and pa.provider_scope_hash=$1
          and (pa.status in ('pending','underpaid','on_hold') or pa.status='failed' and e.event_type='collection.succeeded')
         and (pa.reconcile_lease_token is null or pa.reconcile_lease_until<clock_timestamp())
       order by coalesce(e.processing_attempted_at,e.received_at),e.received_at,e.id limit 50`, [scopeHash]);
    for (const candidate of candidates) {
      try {
        await this.query(this.databaseOrThrow(),
          "update provider_webhook_events set processing_attempted_at=clock_timestamp() where id=$1 and processing_status='received'",
          [candidate.webhookEventId]);
        const session = await this.gateway.getCheckoutSession(candidate.sessionId);
        if (session.checkoutId !== candidate.sessionId || session.reference !== candidate.reference ||
          session.amount !== decimalNgn(parseMoney(candidate.amount)) || session.currency !== "NGN") {
          await this.query(this.databaseOrThrow(),
            "update provider_webhook_events set processing_status='ignored',failure_code='checkout_mismatch',processed_at=clock_timestamp() where id=$1 and processing_status='received'",
            [candidate.webhookEventId]);
          continue;
        }
        await this.transaction(async (tx) => {
          await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, candidate.checkoutAttemptId);
          await this.query(tx, "select id from orders where id=$1 for update", [candidate.orderId]);
          const bound = await this.query<{ id: string }>(tx,
            `update payment_attempts set provider_session_id=$2,updated_at=clock_timestamp()
             where id=$1 and provider_session_id is null and provider_request_dispatched_at is not null
                and provider_scope_hash=$3 and status in ('pending','underpaid','on_hold','failed')
               and (reconcile_lease_token is null or reconcile_lease_until<clock_timestamp()) returning id`,
            [candidate.attemptId, candidate.sessionId, scopeHash]);
          if (bound.length === 1) {
            await this.query(tx,
              `update provider_webhook_events set payment_attempt_id=$2,processing_status='processing'
               where id=$1 and processing_status='received'`, [candidate.webhookEventId, candidate.attemptId]);
          }
        });
      } catch {
        // Keep transiently unavailable webhook hints in the durable inbox for another scan.
      }
    }
  }

  private async associateBoundWebhookEvents(): Promise<void> {
    await this.query(this.databaseOrThrow(),
      `update provider_webhook_events e set payment_attempt_id=pa.id,processing_status='processing'
       from payment_attempts pa join orders o on o.id=pa.order_id
       where e.provider='bachs' and pa.provider='bachs' and e.payment_attempt_id is null
         and e.processing_status='received' and e.provider_session_id=pa.provider_session_id
         and (e.provider_order_reference is null or e.provider_order_reference=o.order_reference)`);
  }

  private async closeRejectedInitiation(intent: {
    paymentAttemptId: string; orderId: string; checkoutAttemptId: string; requestHash: string; scopeHash: string; dispatchLeaseToken: string;
  }, reason: string): Promise<void> {
    await this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, intent.checkoutAttemptId);
      const order = first(await this.query<{ status: string }>(tx,
        "select order_status as status from orders where id=$1 for update", [intent.orderId]));
      const payment = first(await this.query<{ status: string; sessionId: string | null; leaseToken: string | null; leaseValid: boolean }>(tx,
        "select status,provider_session_id as \"sessionId\",reconcile_lease_token as \"leaseToken\",(reconcile_lease_until>clock_timestamp()) as \"leaseValid\" from payment_attempts where id=$1 for update", [intent.paymentAttemptId]));
      if (!order || !payment || order.status !== "pending_payment" || payment.status !== "pending" || payment.sessionId !== null ||
        payment.leaseToken !== intent.dispatchLeaseToken || !payment.leaseValid) return;
      const successHint = first(await this.query<{ id: string }>(tx,
        `select id from provider_webhook_events where provider='bachs' and processing_status in ('received','processing')
           and event_type='collection.succeeded' and (payment_attempt_id=$1 or provider_order_reference=(select order_reference from orders where id=$2))
         limit 1`, [intent.paymentAttemptId, intent.orderId]));
      if (successHint) return;
      const rejected = await this.query<{ id: string }>(tx,
        `update payment_attempts set status='failed',confirmed_at=clock_timestamp(),
           reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp()
         where id=$1 and provider_request_hash=$2 and provider_scope_hash=$3
            and provider_request_dispatched_at is not null and provider_session_id is null
            and reconcile_lease_token=$4 returning id`,
        [intent.paymentAttemptId, intent.requestHash, intent.scopeHash, intent.dispatchLeaseToken]);
      if (rejected.length !== 1) return;
      await this.query(tx, "update checkout_attempts set status='failed' where id=$1 and status='ordered'", [intent.checkoutAttemptId]);
      await this.query(tx, "update orders set order_status='cancelled',updated_at=clock_timestamp() where id=$1", [intent.orderId]);
      await this.enqueueOrderStatusEmail(tx, intent.orderId, "cancelled");
      await this.inventory.releaseAfterPaymentFailureInTransaction(tx as InventoryTransaction, intent.checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: [intent.paymentAttemptId],
      });
      await this.writePaymentEvent(tx, intent.paymentAttemptId, "pending", "failed", "provider_checkout_rejected", { reason });
      await this.query(tx,
        `insert into audit_events (action,entity_type,entity_id,details)
         values ('payments.provider_checkout_rejected','payment_attempt',$1,$2::jsonb)`,
        [intent.paymentAttemptId, JSON.stringify({ reason, orderId: intent.orderId })]);
    });
  }

  private async finishCancelledAttempt(attempt: {
    id: string; orderId: string; checkoutAttemptId: string; leaseToken: string;
  }): Promise<void> {
    await this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, attempt.checkoutAttemptId);
      await this.query(tx, "select id from orders where id=$1 for update", [attempt.orderId]);
      const current = first(await this.query<{ status: string; leaseToken: string | null; leaseValid: boolean }>(tx,
        "select status,reconcile_lease_token as \"leaseToken\",(reconcile_lease_until>clock_timestamp()) as \"leaseValid\" from payment_attempts where id=$1 for update", [attempt.id]));
      if (!current || current.status !== "cancelled" || current.leaseToken !== attempt.leaseToken || !current.leaseValid) return;
      await this.query(tx,
        `update provider_webhook_events set processing_attempted_at=clock_timestamp()
         where payment_attempt_id=$1 and provider='bachs' and event_type='collection.succeeded'
           and processing_status in ('received','processing')`, [attempt.id]);
      await this.query(tx,
        `update provider_webhook_events set processing_status='processed',processed_at=clock_timestamp(),failure_code=null
         where payment_attempt_id=$1 and processing_status in ('received','processing')
           and event_type <> 'collection.succeeded'`, [attempt.id]);
      await this.query(tx,
        "update payment_attempts set reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp() where id=$1",
        [attempt.id]);
    });
  }

  private async confirmSuccess(attempt: { id: string; checkoutAttemptId: string; orderId: string; amount: string; sessionId: string; leaseToken: string }, payment: BachsPaymentRecord): Promise<"succeeded" | "held" | "unchanged"> {
    return this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, attempt.checkoutAttemptId);
      const order = first(await this.query<{ status: string }>(tx,
        "select order_status as status from orders where id=$1 for update", [attempt.orderId]));
      const current = first(await this.query<{ status: string; leaseToken: string | null; leaseValid: boolean; providerReference: string | null; confirmedAt: Date | null }>(tx,
        "select status,reconcile_lease_token as \"leaseToken\",(reconcile_lease_until>clock_timestamp()) as \"leaseValid\",provider_reference as \"providerReference\",confirmed_at as \"confirmedAt\" from payment_attempts where id=$1 for update", [attempt.id]));
      if (!order || !current) throw new NotFoundException();
      if (current.leaseToken !== attempt.leaseToken || !current.leaseValid) return "unchanged";
      if (current.status === "succeeded" && order.status === "paid") return "unchanged";
      if (current.status === "on_hold" && order.status === "on_hold" && current.confirmedAt !== null && current.providerReference === payment.paymentId) {
        await this.markWebhookEventsProcessed(tx, attempt.id);
        await this.query(tx,
          "update payment_attempts set reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$2",
          [attempt.id, attempt.leaseToken]);
        return "unchanged";
      }
      if (current.status === "on_hold" && order.status === "on_hold" && current.confirmedAt !== null) {
        await this.writePaymentEvent(tx, attempt.id, "on_hold", "on_hold", "additional_provider_capture_manual_review", {
          checkoutId: attempt.sessionId, chargeId: payment.paymentId, amount: payment.amount,
          amountPaid: payment.amountPaid, currency: payment.currency, status: payment.status,
          feeAmount: payment.feeAmount, feeCurrency: payment.feeCurrency, feePaidBy: payment.feePaidBy,
          paymentMethod: payment.paymentMethod, refundable: payment.refundable,
        });
        await this.markWebhookEventsProcessed(tx, attempt.id);
        await this.query(tx,
          "update payment_attempts set reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$2",
          [attempt.id, attempt.leaseToken]);
        return "held";
      }
      const reservations = await this.query<{ status: string }>(tx,
        "select status from stock_reservations where checkout_attempt_id=$1 for update", [attempt.checkoutAttemptId]);
      if (!["pending_payment", "on_hold"].includes(order.status) || reservations.length === 0 || reservations.some((row) => row.status !== "active")) {
        await this.query(tx, "update orders set order_status='on_hold',updated_at=clock_timestamp() where id=$1", [attempt.orderId]);
        await this.enqueueOrderStatusEmail(tx, attempt.orderId, "on_hold");
        await this.query(tx, `update payment_attempts set status='on_hold',provider_reference=$2,provider_amount_paid=$3,
          provider_currency=$4,provider_is_refundable=$5,provider_fee_amount=$6,provider_fee_currency=$7,
          provider_fee_paid_by=$8,provider_merchant_bears_cost=$9,provider_payment_method=$10,
          confirmed_at=clock_timestamp(),reconcile_lease_token=null,
          reconcile_lease_until=null,updated_at=clock_timestamp() where id=$1`,
          [attempt.id, payment.paymentId, payment.amountPaid ?? null, payment.currency ?? null, payment.refundable ?? null,
            payment.feeAmount ?? null, payment.feeCurrency ?? null, payment.feePaidBy ?? null,
            payment.merchantBearsCost ?? null, payment.paymentMethod ?? null]);
        await this.writePaymentEvent(tx, attempt.id, current.status, "on_hold", "late_or_unreserved_success", {
          checkoutId: attempt.sessionId, chargeId: payment.paymentId, baseAmount: decimalNgn(parseMoney(attempt.amount)),
          amount: payment.amount, amountPaid: payment.amountPaid, currency: payment.currency,
          feeAmount: payment.feeAmount, feeCurrency: payment.feeCurrency, feePaidBy: payment.feePaidBy,
          merchantBearsCost: payment.merchantBearsCost, paymentMethod: payment.paymentMethod, refundable: payment.refundable,
        });
        await this.markWebhookEventsProcessed(tx, attempt.id);
        return "held";
      }
      await this.query(tx,
        `update payment_attempts set status='succeeded',provider_reference=$2,provider_amount=$3,provider_currency=$4,
           provider_amount_paid=$5,provider_fee_amount=$6,provider_fee_currency=$7,provider_fee_paid_by=$8,
           provider_merchant_bears_cost=$9,provider_payment_method=$10,provider_is_refundable=$11,
           confirmed_at=clock_timestamp(),reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp()
         where id=$1`, [attempt.id, payment.paymentId, decimalNgn(parseMoney(attempt.amount)), payment.currency, payment.amountPaid ?? null,
          payment.feeAmount ?? null, payment.feeCurrency ?? null, payment.feePaidBy ?? null,
          payment.merchantBearsCost ?? null, payment.paymentMethod ?? null, payment.refundable ?? null]);
      await this.inventory.consumeInTransaction(tx as InventoryTransaction, attempt.id);
      await this.query(tx, "update orders set order_status='paid',updated_at=clock_timestamp() where id=$1", [attempt.orderId]);
      await this.query(tx, `insert into email_outbox (idempotency_key,event_type,recipient,payload)
        select 'cod409:order-paid:' || id,'guest_order.paid',customer_email,
          jsonb_build_object('orderId',id,'orderReference',order_reference,'orderStatus','paid','productTotalKobo',product_total_kobo::text)
        from orders where id=$1 on conflict (idempotency_key) do nothing`, [attempt.orderId]);
      await this.writePaymentEvent(tx, attempt.id, current.status, "succeeded", "provider_reconciled_success", {
        checkoutId: attempt.sessionId, chargeId: payment.paymentId, baseAmount: decimalNgn(parseMoney(attempt.amount)),
        amountPaid: payment.amountPaid, feeAmount: payment.feeAmount, feeCurrency: payment.feeCurrency,
      });
      await this.markWebhookEventsProcessed(tx, attempt.id);
      return "succeeded";
    });
  }

  private async hold(attempt: { id: string; orderId: string; checkoutAttemptId: string; leaseToken: string }, reason: string, evidence?: BachsPaymentRecord): Promise<void> {
    await this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, attempt.checkoutAttemptId);
      const current = first(await this.query<{ status: string; leaseToken: string | null; leaseValid: boolean }>(tx,
        "select status,reconcile_lease_token as \"leaseToken\",(reconcile_lease_until>clock_timestamp()) as \"leaseValid\" from payment_attempts where id=$1 for update", [attempt.id]));
      if (!current || current.leaseToken !== attempt.leaseToken || !current.leaseValid) return;
      const reportedAmountPaid = evidence?.amountPaid ?? null;
      const parsedAmountPaid = reportedAmountPaid === null ? null : parseDecimalNgn(reportedAmountPaid);
      const capturedFunds = evidence?.status?.toLowerCase() === "succeeded" && parsedAmountPaid !== null && parsedAmountPaid > 0n;
      const matchesExpectedCurrency = evidence?.currency === "NGN";
      await this.query(tx,
        `update payment_attempts set status='on_hold',provider_reference=coalesce($2,provider_reference),
           provider_amount_paid=case when $4='NGN' then coalesce($3,provider_amount_paid) else provider_amount_paid end,
           provider_fee_amount=coalesce($5,provider_fee_amount),provider_fee_currency=coalesce($6,provider_fee_currency),
           provider_fee_paid_by=coalesce($7,provider_fee_paid_by),provider_merchant_bears_cost=coalesce($8,provider_merchant_bears_cost),
           provider_payment_method=coalesce($9,provider_payment_method),provider_is_refundable=coalesce($10,provider_is_refundable),
           confirmed_at=case when $11 then coalesce(confirmed_at,clock_timestamp())
             when status in ('failed','cancelled') then null else confirmed_at end,
           reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp() where id=$1`,
        [attempt.id, evidence?.paymentId ?? null, evidence?.amountPaid ?? null, matchesExpectedCurrency ? evidence?.currency : null,
          evidence?.feeAmount ?? null, evidence?.feeCurrency ?? null, evidence?.feePaidBy ?? null,
          evidence?.merchantBearsCost ?? null, evidence?.paymentMethod ?? null, evidence?.refundable ?? null, capturedFunds]);
      await this.query(tx, "update orders set order_status='on_hold',updated_at=clock_timestamp() where id=$1 and order_status in ('pending_payment','cancelled')", [attempt.orderId]);
      await this.enqueueOrderStatusEmail(tx, attempt.orderId, "on_hold");
      await this.writePaymentEvent(tx, attempt.id, current.status, "on_hold", reason, evidence ? {
        chargeId: evidence.paymentId, status: evidence.status, amount: evidence.amount, amountPaid: evidence.amountPaid,
        currency: evidence.currency, feeAmount: evidence.feeAmount, feeCurrency: evidence.feeCurrency,
        feePaidBy: evidence.feePaidBy, merchantBearsCost: evidence.merchantBearsCost,
        paymentMethod: evidence.paymentMethod, refundable: evidence.refundable,
      } : {});
      if (capturedFunds) await this.markWebhookEventsProcessed(tx, attempt.id);
      else await this.query(tx,
        `update provider_webhook_events set processing_status='processed',processed_at=clock_timestamp(),failure_code=null
         where payment_attempt_id=$1 and processing_status in ('received','processing') and event_type <> 'collection.succeeded'`,
        [attempt.id]);
    });
  }

  private async closeExpired(attempt: { id: string; checkoutAttemptId: string; orderId: string; amount: string; leaseToken: string }): Promise<boolean> {
    return this.transaction(async (tx) => {
      await this.inventory.lockCheckoutAttemptForUpdate(tx as InventoryTransaction, attempt.checkoutAttemptId);
      const order = first(await this.query<{ status: string }>(tx,
        "select order_status as status from orders where id=$1 for update", [attempt.orderId]));
      const payment = first(await this.query<{ status: string; leaseToken: string | null; leaseValid: boolean; providerReference: string | null }>(tx,
        "select status,reconcile_lease_token as \"leaseToken\",(reconcile_lease_until>clock_timestamp()) as \"leaseValid\",provider_reference as \"providerReference\" from payment_attempts where id=$1 for update", [attempt.id]));
      if (!order || !payment || payment.leaseToken !== attempt.leaseToken || !payment.leaseValid || !["pending_payment", "on_hold"].includes(order.status) || !["pending", "underpaid", "on_hold"].includes(payment.status)) return false;
      if (payment.providerReference !== null) {
        await this.query(tx,
          "update payment_attempts set reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$2",
          [attempt.id, attempt.leaseToken]);
        return false;
      }
      const successHint = first(await this.query<{ id: string }>(tx,
        `select id from provider_webhook_events where payment_attempt_id=$1 and provider='bachs'
           and event_type='collection.succeeded' and processing_status in ('received','processing')
         order by received_at,id limit 1 for update`, [attempt.id]));
      if (successHint) {
        await this.query(tx,
          "update provider_webhook_events set processing_attempted_at=clock_timestamp() where id=$1 and processing_status in ('received','processing')",
          [successHint.id]);
        await this.query(tx,
          "update payment_attempts set reconcile_lease_token=null,reconcile_lease_until=null,updated_at=clock_timestamp() where id=$1 and reconcile_lease_token=$2",
          [attempt.id, attempt.leaseToken]);
        return false;
      }
      await this.query(tx, "update checkout_attempts set status='expired' where id=$1 and status='ordered'", [attempt.checkoutAttemptId]);
      await this.query(tx, "update payment_attempts set status='cancelled',reconcile_lease_token=null,reconcile_lease_until=null,confirmed_at=clock_timestamp(),updated_at=clock_timestamp() where id=$1", [attempt.id]);
      await this.inventory.releaseAfterPaymentFailureInTransaction(tx as InventoryTransaction, attempt.checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: [attempt.id],
      });
      await this.query(tx, "update orders set order_status='cancelled',updated_at=clock_timestamp() where id=$1 and order_status in ('pending_payment','on_hold')", [attempt.orderId]);
      await this.enqueueOrderStatusEmail(tx, attempt.orderId, "cancelled");
      await this.writePaymentEvent(tx, attempt.id, payment.status, "cancelled", "provider_terminal_checkout", {});
      await this.markWebhookEventsProcessed(tx, attempt.id);
      return true;
    });
  }

  private async releaseLease(attempt: { id: string; leaseToken: string }): Promise<void> {
    await this.query(this.databaseOrThrow(),
      "update payment_attempts set reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$2", [attempt.id, attempt.leaseToken]);
  }

  private async writePaymentEvent(tx: SqlExecutor, attemptId: string, previous: string, next: string, event: string, details: Record<string, unknown>): Promise<void> {
    await this.query(tx,
      "insert into payment_events (payment_attempt_id,event_type,previous_status,next_status,details) values ($1,$2,$3,$4,$5::jsonb)",
      [attemptId, event, previous, next, JSON.stringify(details)]);
  }

  private async enqueueOrderStatusEmail(tx: SqlExecutor, orderId: string, status: string): Promise<void> {
    await this.query(tx, `insert into email_outbox (idempotency_key,event_type,recipient,payload)
      select 'cod409:order-status:' || id || ':' || $2,'guest_order.status',customer_email,
        jsonb_build_object('orderId',id,'orderReference',order_reference,'orderStatus',$2,'productTotalKobo',product_total_kobo::text)
      from orders where id=$1 on conflict (idempotency_key) do nothing`, [orderId, status]);
  }

  private async markWebhookEventsProcessed(tx: SqlExecutor, attemptId: string): Promise<void> {
    await this.query(tx,
      `update provider_webhook_events set processing_status='processed',processed_at=clock_timestamp(),failure_code=null
       where payment_attempt_id=$1 and processing_status in ('received','processing')`, [attemptId]);
  }

  private async consumePaymentInitiationRateLimit(tokenHash: string): Promise<void> {
    const row = first(await this.query<{ requestCount: number; retryAfterSeconds: number }>(this.databaseOrThrow(),
      `with time_window as (
         select date_bin(interval '1 minute',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00') as starts_at,
                greatest(1,ceil(extract(epoch from date_bin(interval '1 minute',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00') + interval '1 minute' - statement_timestamp()))::int) as retry_after
       ), expired as (
         delete from checkout_rate_limits where window_started_at < date_bin(interval '1 minute',statement_timestamp(),timestamptz '2000-01-01 00:00:00+00') - interval '2 minutes' returning 1
       ), counted as (
         insert into checkout_rate_limits (client_key_hash,window_started_at,request_count)
         select $1,(select starts_at from time_window),1 where (select count(*) from expired)>=0
         on conflict (client_key_hash,window_started_at) do update set request_count=checkout_rate_limits.request_count+1
         returning request_count
       ) select counted.request_count as "requestCount",time_window.retry_after as "retryAfterSeconds"
         from counted cross join time_window`, [sha256(`payment-init:${tokenHash}`)]));
    if (!row) throw new InternalServerErrorException();
    if (row.requestCount > 10) throw new HttpException({ code: "RATE_LIMITED", retryAfterSeconds: row.retryAfterSeconds }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private databaseOrThrow(): Database { if (!this.database) throw new InternalServerErrorException(); return this.database; }
  private async transaction<T>(work: (tx: InventoryTransaction) => Promise<T>): Promise<T> {
    return this.databaseOrThrow().transaction(async (tx) => {
      await this.query(tx, "set transaction isolation level read committed");
      return work(tx as InventoryTransaction);
    });
  }
  private async query<T>(executor: SqlExecutor, text: string, values: unknown[] = []): Promise<T[]> {
    return (await executor.execute(bindSql(text, values))).rows as T[];
  }
}

function checkoutRequest(orderReference: string, amountKobo: bigint, customerEmail: string, idempotencyKey: string, successUrl: string, cancelUrl: string) {
  return { orderReference, amount: decimalNgn(amountKobo), currency: "NGN", customerEmail, idempotencyKey, successUrl, cancelUrl };
}
export function validPaidAmount(payment: BachsPaymentRecord, baseAmount: bigint): boolean {
  const paid = parseDecimalNgn(payment.amountPaid);
  const paymentAmount = parseDecimalNgn(payment.amount);
  const fee = parseDecimalNgn(payment.feeAmount);
  if (paid === null || paymentAmount !== paid || fee === null || payment.feeCurrency !== "NGN") return false;
  if (payment.merchantBearsCost === true) return paid === baseAmount && payment.feePaidBy === "merchant";
  if (payment.merchantBearsCost === false && ["merchant", "platform"].includes(payment.feePaidBy ?? "")) return paid === baseAmount;
  if (payment.merchantBearsCost === false && (payment.feePaidBy == null || payment.feePaidBy === "customer")) return paid === baseAmount + fee;
  return false;
}
function validHttpsOrigin(value: string | undefined): string {
  if (!value) throw new ServiceUnavailableException({ code: "CHECKOUT_RETURN_ORIGIN_UNAVAILABLE" });
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    return url.origin;
  } catch { throw new ServiceUnavailableException({ code: "CHECKOUT_RETURN_ORIGIN_UNAVAILABLE" }); }
}
function decimalNgn(kobo: bigint): string { return `${kobo / 100n}.${(kobo % 100n).toString().padStart(2, "0")}`; }
function parseMoney(value: string): bigint { if (!/^(?:0|[1-9]\d*)$/.test(value)) throw new ConflictException({ code: "PAYMENT_AMOUNT_INVALID" }); return BigInt(value); }
function parseDecimalNgn(value: string | undefined): bigint | null {
  if (!value || !/^(?:0|[1-9]\d*)\.\d{2}$/.test(value)) return null;
  const [major, minor] = value.split(".");
  return BigInt(major!) * 100n + BigInt(minor!);
}
function sha256(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }
function first<T>(rows: T[]): T | undefined { return rows[0]; }
function bindSql(text: string, values: unknown[]): SQL {
  const query = sql.empty(); const pattern = /\$(\d+)/g; let previous = 0; let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    query.append(sql.raw(text.slice(previous, match.index)));
    const value = values[Number(match[1]) - 1]; if (value === undefined) throw new Error("Payment SQL parameter is missing.");
    query.append(sql`${sql.param(value)}`); previous = match.index + match[0].length;
  }
  query.append(sql.raw(text.slice(previous))); return query;
}
