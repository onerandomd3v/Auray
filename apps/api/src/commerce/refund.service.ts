import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { DATABASE_POOL } from "../database/readiness.js";
import { PAYMENT_GATEWAY } from "../providers/providers.module.js";
import { ProviderError, type PaymentGateway, type RefundResult } from "../providers/contracts.js";
import { validPaidAmount } from "./payment.service.js";
import type { Pool, PoolClient } from "pg";

const REFUND_LEASE_SECONDS = 60;
const BachsRefundIdempotencyWindowMs = 24 * 60 * 60 * 1000;
const ACTIVE_REFUND_STATUSES = ["requested", "pending", "ambiguous", "succeeded"] as const;

interface CreateRefundInput {
  paymentAttemptId: string;
  amountKobo: string;
  idempotencyKey: string;
  retryOfRefundId?: string;
  reason?: string;
  confirmed: boolean;
  adminId: number;
}
export type RefundReviewPayment = Readonly<{
  paymentAttemptId: string;
  orderReference: string;
  createdAt: Date;
  paymentStatus: string;
  amountKobo: string;
  maxRefundAmountKobo: string;
  currency: string;
  eligible: boolean;
  canRetry: boolean;
  refund: Readonly<{ id: string; amountKobo: string; currency: string; status: RefundStatus; requestedAt: Date }> | null;
}>;
export type RefundReviewPage = Readonly<{ data: readonly RefundReviewPayment[]; nextCursor: string | null }>;
export type RefundAuditPage = Readonly<{
  data: readonly Readonly<{ id: string; refundRequestId: string; eventType: string; status: RefundStatus; at: Date }>[];
  nextCursor: string | null;
}>;
interface RefundRecord {
  requestId: string;
  paymentAttemptId: string;
  liveChargeId: string;
  orderReference: string;
  productAmountKobo: string;
  paymentStatus: string;
  paymentCurrency: string;
  paymentProvider: string;
  chargeId: string;
  sessionId: string;
  collectedAmount: string;
  paymentMethod: string;
  paymentRefundable: boolean;
  paymentConfirmedAt: Date | null;
  requestAmountKobo: string;
  requestStatus: RefundStatus;
  requestHash: string;
  providerScopeHash: string;
  providerMerchantId: string | null;
  providerEnvironment: string | null;
  providerFeeBearer: string | null;
  dispatchFeeBearer: "org" | "customer" | null;
  feePolicyVersion: number;
  reason: string | null;
  attemptId: string;
  providerReference: string;
  providerIdempotencyKey: string;
  providerRefundId: string | null;
  signedProviderRefundId: string | null;
  attemptStatus: RefundStatus;
  requestedAmount: string;
  dispatchedAt: Date | null;
  leaseToken: string | null;
  leaseValid: boolean;
}
type RefundStatus = "requested" | "pending" | "ambiguous" | "succeeded" | "failed" | "cancelled";
type Queryable = Pick<PoolClient, "query">;

@Injectable()
export class RefundService {
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool | undefined,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  async create(input: CreateRefundInput): Promise<Record<string, unknown>> {
    const amountKobo = parsePositiveKobo(input.amountKobo);
    const paymentAttemptId = input.paymentAttemptId.toLowerCase();
    if (!input.confirmed) throw new BadRequestException({ code: "REFUND_CONFIRMATION_REQUIRED" });
    if (!UUID_PATTERN.test(input.paymentAttemptId) || !IDEMPOTENCY_PATTERN.test(input.idempotencyKey)) {
      throw new BadRequestException({ code: "REFUND_REQUEST_INVALID" });
    }
    if (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.length < 1 || input.reason.length > 500)) {
      throw new BadRequestException({ code: "REFUND_REASON_INVALID" });
    }
    if (input.retryOfRefundId !== undefined && !UUID_PATTERN.test(input.retryOfRefundId)) {
      throw new BadRequestException({ code: "REFUND_RETRY_REFERENCE_INVALID" });
    }
    const requestIntent = { paymentAttemptId, amountKobo: amountKobo.toString(), reason: input.reason ?? null };
    const requestHash = sha256(JSON.stringify(input.retryOfRefundId === undefined
      ? requestIntent
      : { ...requestIntent, retryOfRefundId: input.retryOfRefundId.toLowerCase() }));
    const intent = await this.transaction(async (client) => {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [input.idempotencyKey]);
      const prior = await this.findByIdempotencyKey(client, input.idempotencyKey, true);
      if (prior) {
        this.assertSameIntent(prior, requestHash);
        if (prior.providerScopeHash !== this.providerScope("org") && this.canRetireUndispatchedIntent(prior)) {
          await this.retireUndispatchedIntent(client, prior, input.adminId);
          const retired = await this.findRequest(client, prior.requestId, true);
          if (!retired) throw new InternalServerErrorException();
          return retired;
        }
        return prior;
      }

      const payment = (await client.query<{
        id: string; status: string; provider: string; orderCurrency: string; amountKobo: string;
        providerCurrency: string | null; providerAmountPaid: string | null; providerPaymentMethod: string | null;
        providerRefundable: boolean | null; providerReference: string | null; providerSessionId: string | null;
        confirmedAt: Date | null; orderReference: string; productAmountKobo: string;
      }>(
        `select pa.id,pa.status,pa.provider,pa.order_currency as "orderCurrency",pa.amount_kobo::text as "amountKobo",
                pa.provider_currency as "providerCurrency",pa.provider_amount_paid as "providerAmountPaid",
                pa.provider_payment_method as "providerPaymentMethod",pa.provider_is_refundable as "providerRefundable",
                pa.provider_reference as "providerReference",pa.provider_session_id as "providerSessionId",pa.confirmed_at as "confirmedAt",
                o.order_reference as "orderReference",o.product_total_kobo::text as "productAmountKobo"
         from payment_attempts pa join orders o on o.id=pa.order_id where pa.id=$1 for update of pa`,
        [paymentAttemptId],
      )).rows[0];
      if (!payment) throw new NotFoundException({ code: "PAYMENT_NOT_FOUND" });
      const priorAfterPaymentLock = await this.findByIdempotencyKey(client, input.idempotencyKey, true);
      if (priorAfterPaymentLock) return this.assertSameIntent(priorAfterPaymentLock, requestHash);
      assertStoredEligibility(payment, amountKobo);

      const latest = (await client.query<{ id: string; status: RefundStatus }>(
        `select id,status from refund_requests where payment_attempt_id=$1 order by requested_at desc,id desc limit 1 for update`, [payment.id],
      )).rows[0];
      if (latest && ["failed", "cancelled"].includes(latest.status)) {
        if (input.retryOfRefundId?.toLowerCase() !== latest.id) {
          throw new ConflictException({ code: "REFUND_RETRY_CONFIRMATION_REQUIRED" });
        }
      } else if (input.retryOfRefundId !== undefined) {
        throw new ConflictException({ code: "REFUND_RETRY_NOT_ALLOWED" });
      }

      const existingActive = (await client.query<{ id: string }>(
        `select id from refund_requests where payment_attempt_id=$1 and status=any($2::text[]) for update`,
        [payment.id, [...ACTIVE_REFUND_STATUSES]],
      )).rows[0];
      if (existingActive) {
        const active = await this.findRequest(client, existingActive.id, true);
        if (!active || active.providerScopeHash === this.providerScope("org") || !this.canRetireUndispatchedIntent(active) ||
            !await this.retireUndispatchedIntent(client, active, input.adminId)) {
          throw new ConflictException({ code: "REFUND_ALREADY_EXISTS" });
        }
      }

      const providerScopeHash = this.providerScope("org");
      const providerEnvironment = this.currentProviderEnvironment();
      const requestId = randomUUID();
      const attemptId = randomUUID();
      const providerReference = `AUR-REF-${requestId}`;
      const providerIdempotencyKey = `auray-refund-${requestId}`;
      const requestedAmount = koboToDecimal(amountKobo);
      await client.query(
        `insert into refund_requests (id,payment_attempt_id,idempotency_key,request_hash,provider_scope_hash,provider_environment,amount_kobo,currency,status,requested_by,reason)
         values ($1,$2,$3,$4,$5,$6,$7,'NGN','requested',$8,$9)`,
        [requestId, payment.id, input.idempotencyKey, requestHash, providerScopeHash, providerEnvironment, amountKobo.toString(), input.adminId, input.reason ?? null],
      );
      await client.query(
         `insert into refund_attempts (id,refund_request_id,provider,provider_reference,provider_idempotency_key,provider_charge_id,
            requested_amount,status,fee_policy_version)
          values ($1,$2,'bachs',$3,$4,$5,$6,'requested',2)`,
        [attemptId, requestId, providerReference, providerIdempotencyKey, payment.providerReference, requestedAmount],
      );
      await this.appendRefundEvent(client, requestId, attemptId, "refund.requested", "requested", {
        paymentAttemptId: payment.id, chargeId: payment.providerReference, amountKobo: amountKobo.toString(), currency: "NGN",
        ...(input.retryOfRefundId ? { retryOfRefundId: input.retryOfRefundId.toLowerCase() } : {}),
      });
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values ($1,'refund.requested','refund_request',$2,$3::jsonb)`,
        [input.adminId, requestId, JSON.stringify({ paymentAttemptId: payment.id, amountKobo: amountKobo.toString(), currency: "NGN", provider: "bachs" })],
      );
      const created = await this.findRequest(client, requestId, true);
      if (!created) throw new InternalServerErrorException();
      return { ...created, requestHash, providerScopeHash, providerEnvironment, requestStatus: "requested" as const, attemptStatus: "requested" as const,
        dispatchedAt: null, leaseToken: null, leaseValid: false };
    });

    if (intent.requestStatus === "requested" && !intent.dispatchedAt) await this.dispatch(intent, input.adminId);
    else if (["pending", "ambiguous"].includes(intent.requestStatus)) await this.reconcile(intent.requestId, input.adminId);
    return this.get(intent.requestId);
  }

  /** Lists recent Bachs payment attempts and refund evidence for the authenticated owner review screen. */
  async listReviewPayments(cursor?: string): Promise<RefundReviewPage> {
    const before = decodeReviewCursor(cursor);
    if (before) {
      const anchor = await this.poolOrThrow().query("select 1 from payment_attempts where id=$1", [before]);
      if (anchor.rowCount !== 1) throw new BadRequestException({ code: "REFUND_REVIEW_CURSOR_INVALID" });
    }
    const rows = (await this.poolOrThrow().query<{
      paymentAttemptId: string; orderReference: string; createdAt: Date; paymentStatus: string; provider: string;
      orderCurrency: string; amountKobo: string; providerCurrency: string | null; providerAmountPaid: string | null;
      providerPaymentMethod: string | null; providerRefundable: boolean | null; providerReference: string | null;
      providerSessionId: string | null; confirmedAt: Date | null; productAmountKobo: string;
      activeRefundExists: boolean; refundId: string | null; refundAmountKobo: string | null;
      refundCurrency: string | null; refundStatus: RefundStatus | null; refundRequestedAt: Date | null;
    }>(
      `select pa.id as "paymentAttemptId",o.order_reference as "orderReference",pa.created_at as "createdAt",
              pa.status as "paymentStatus",pa.provider,pa.order_currency as "orderCurrency",pa.amount_kobo::text as "amountKobo",
              pa.provider_currency as "providerCurrency",pa.provider_amount_paid as "providerAmountPaid",
              pa.provider_payment_method as "providerPaymentMethod",pa.provider_is_refundable as "providerRefundable",
              pa.provider_reference as "providerReference",pa.provider_session_id as "providerSessionId",pa.confirmed_at as "confirmedAt",
              o.product_total_kobo::text as "productAmountKobo",
              exists(select 1 from refund_requests active where active.payment_attempt_id=pa.id and active.status=any($1::text[])) as "activeRefundExists",
              latest.id as "refundId",latest."amountKobo" as "refundAmountKobo",latest.currency as "refundCurrency",
              latest.status as "refundStatus",latest."requestedAt" as "refundRequestedAt"
       from payment_attempts pa join orders o on o.id=pa.order_id
       left join lateral (
         select rr.id,rr.amount_kobo::text as "amountKobo",rr.currency,rr.status,rr.requested_at as "requestedAt"
         from refund_requests rr where rr.payment_attempt_id=pa.id order by rr.requested_at desc,rr.id desc limit 1
       ) latest on true
       where (pa.status in ('succeeded','on_hold') or latest.id is not null)
         and ($2::uuid is null or (pa.created_at,pa.id)<(select anchor.created_at,anchor.id from payment_attempts anchor where anchor.id=$2))
       order by pa.created_at desc,pa.id desc limit 101`,
      [[...ACTIVE_REFUND_STATUSES], before],
    )).rows;
    const hasMore = rows.length > 100;
    const pageRows = rows.slice(0, 100);
    const data = pageRows.map((payment): RefundReviewPayment => {
      const storedEligible = isStoredRefundEligible(payment);
      const eligible = storedEligible && !payment.activeRefundExists;
      const paidKobo = parseNgnDecimal(payment.providerAmountPaid);
      const productKobo = safePositiveKobo(payment.productAmountKobo);
      const maximum = eligible && paidKobo !== null && productKobo !== null
        ? (paidKobo < productKobo ? paidKobo : productKobo).toString()
        : "0";
      return {
        paymentAttemptId: payment.paymentAttemptId, orderReference: payment.orderReference, createdAt: payment.createdAt,
        paymentStatus: payment.paymentStatus, amountKobo: payment.amountKobo, maxRefundAmountKobo: maximum,
        currency: payment.orderCurrency, eligible,
        canRetry: eligible && (payment.refundStatus === "failed" || payment.refundStatus === "cancelled"),
        refund: payment.refundId ? { id: payment.refundId, amountKobo: payment.refundAmountKobo!, currency: payment.refundCurrency!, status: payment.refundStatus!, requestedAt: payment.refundRequestedAt! } : null,
      };
    });
    const last = hasMore ? pageRows.at(-1) : undefined;
    return { data, nextCursor: last ? encodeReviewCursor(last.paymentAttemptId) : null };
  }

  /** Returns one bounded audit page, with both the cursor anchor and event rows scoped to one payment attempt. */
  async listReviewHistory(paymentAttemptId: string, cursor?: string): Promise<RefundAuditPage> {
    const paymentId = paymentAttemptId.toLowerCase();
    if (!UUID_PATTERN.test(paymentAttemptId)) throw new BadRequestException({ code: "REFUND_AUDIT_PAYMENT_INVALID" });
    const beforeEventId = decodeUuidCursor(cursor, "REFUND_AUDIT_CURSOR_INVALID");
    if (beforeEventId) {
      const anchor = await this.poolOrThrow().query(
        `select 1 from refund_events re join refund_requests rr on rr.id=re.refund_request_id
         where re.id=$1 and rr.payment_attempt_id=$2`, [beforeEventId, paymentId],
      );
      if (anchor.rowCount !== 1) throw new BadRequestException({ code: "REFUND_AUDIT_CURSOR_INVALID" });
    }
    const rows = (await this.poolOrThrow().query<{ id: string; refundRequestId: string; eventType: string; status: RefundStatus; at: Date }>(
      `select re.id::text as id,rr.id::text as "refundRequestId",re.event_type as "eventType",re.status,re.recorded_at as at
       from refund_events re join refund_requests rr on rr.id=re.refund_request_id
       where rr.payment_attempt_id=$1
         and ($2::uuid is null or (re.recorded_at,re.id)<(
           select anchor.recorded_at,anchor.id from refund_events anchor
           join refund_requests anchor_request on anchor_request.id=anchor.refund_request_id
           where anchor.id=$2 and anchor_request.payment_attempt_id=$1))
       order by re.recorded_at desc,re.id desc limit 51`, [paymentId, beforeEventId],
    )).rows;
    const hasMore = rows.length > 50;
    const data = rows.slice(0, 50);
    const last = hasMore ? data.at(-1) : undefined;
    return { data, nextCursor: last ? encodeReviewCursor(last.id) : null };
  }

  async get(requestId: string): Promise<Record<string, unknown>> {
    if (!UUID_PATTERN.test(requestId)) throw new NotFoundException({ code: "REFUND_NOT_FOUND" });
    const result = await this.poolOrThrow().query<{
      id: string; paymentAttemptId: string; amountKobo: string; currency: string; status: RefundStatus;
      requestedAt: Date; updatedAt: Date; providerReference: string | null; providerRefundId: string | null;
      providerAmount: string | null; providerCurrency: string | null; refundedAmount: string | null; failureCode: string | null;
      paymentStatus: string; provider: string; orderCurrency: string; paymentAmountKobo: string; providerCurrencyPaid: string | null;
      providerAmountPaid: string | null; providerPaymentMethod: string | null; providerRefundable: boolean | null;
      providerChargeId: string | null; providerSessionId: string | null; confirmedAt: Date | null; productAmountKobo: string;
      latestRefundId: string; hasActiveRefund: boolean;
    }>(
      `select rr.id,rr.payment_attempt_id as "paymentAttemptId",rr.amount_kobo::text as "amountKobo",rr.currency,rr.status,
              rr.requested_at as "requestedAt",rr.updated_at as "updatedAt",ra.provider_reference as "providerReference",
              ra.provider_refund_id as "providerRefundId",ra.provider_amount as "providerAmount",ra.provider_currency as "providerCurrency",
              ra.refunded_amount as "refundedAmount",ra.failure_code as "failureCode",
              pa.status as "paymentStatus",pa.provider,pa.order_currency as "orderCurrency",pa.amount_kobo::text as "paymentAmountKobo",
              pa.provider_currency as "providerCurrencyPaid",pa.provider_amount_paid as "providerAmountPaid",
              pa.provider_payment_method as "providerPaymentMethod",pa.provider_is_refundable as "providerRefundable",
              pa.provider_reference as "providerChargeId",pa.provider_session_id as "providerSessionId",pa.confirmed_at as "confirmedAt",
              o.product_total_kobo::text as "productAmountKobo",
              (select latest.id from refund_requests latest where latest.payment_attempt_id=pa.id order by latest.requested_at desc,latest.id desc limit 1) as "latestRefundId",
              exists(select 1 from refund_requests active where active.payment_attempt_id=pa.id and active.status=any($2::text[])) as "hasActiveRefund"
       from refund_requests rr join refund_attempts ra on ra.refund_request_id=rr.id
       join payment_attempts pa on pa.id=rr.payment_attempt_id join orders o on o.id=pa.order_id where rr.id=$1`, [requestId, [...ACTIVE_REFUND_STATUSES]],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException({ code: "REFUND_NOT_FOUND" });
    const canRetry = row.latestRefundId === row.id && !row.hasActiveRefund && ["failed", "cancelled"].includes(row.status) &&
      isStoredRefundEligible({
        paymentStatus: row.paymentStatus, provider: row.provider, orderCurrency: row.orderCurrency, amountKobo: row.paymentAmountKobo,
        providerCurrency: row.providerCurrencyPaid, providerAmountPaid: row.providerAmountPaid, providerPaymentMethod: row.providerPaymentMethod,
        providerRefundable: row.providerRefundable, providerReference: row.providerChargeId, providerSessionId: row.providerSessionId,
        confirmedAt: row.confirmedAt, productAmountKobo: row.productAmountKobo,
      });
    return { id: row.id, paymentAttemptId: row.paymentAttemptId, amountKobo: row.amountKobo, currency: row.currency,
      status: row.status, requestedAt: row.requestedAt, updatedAt: row.updatedAt,
      providerReference: row.providerReference, providerRefundId: row.providerRefundId,
      providerAmount: row.providerAmount, providerCurrency: row.providerCurrency, refundedAmount: row.refundedAmount,
      failureCode: row.failureCode,
      canRetry };
  }

  async reconcile(requestId: string, adminId: number | null): Promise<boolean> {
    if (!UUID_PATTERN.test(requestId)) throw new NotFoundException({ code: "REFUND_NOT_FOUND" });
    const token = randomUUID();
    const claim = await this.transaction(async (client) => {
      const row = await this.findRequest(client, requestId, true);
      if (!row || ["succeeded", "failed", "cancelled"].includes(row.requestStatus)) return null;
      if (row.requestStatus === "requested" && !row.dispatchedAt) return { kind: "dispatch" as const, row };
      const claim = await client.query(
        `update refund_attempts set reconcile_lease_token=$2,reconcile_lease_until=clock_timestamp()+($3::int*interval '1 second')
         where id=$1 and (reconcile_lease_token is null or reconcile_lease_until<clock_timestamp()) returning id`,
        [row.attemptId, token, REFUND_LEASE_SECONDS],
      );
      if ((claim.rowCount ?? 0) !== 1) return null;
      return { kind: "reconcile" as const, intent: { ...row, leaseToken: token, leaseValid: true } };
    });
    if (!claim) return false;
    if (claim.kind === "dispatch") {
      await this.dispatch(claim.row, adminId);
      return false;
    }
    const intent = claim.intent;
    if (intent.providerEnvironment !== this.currentProviderEnvironment()) {
      await this.finishAmbiguous(intent, "refund_provider_environment_changed", adminId);
      return false;
    }
    if (intent.providerMerchantId) {
      try {
        const identity = await this.gateway.getMerchantIdentity();
        if (identity.id !== intent.providerMerchantId) {
          await this.finishAmbiguous(intent, "refund_provider_merchant_changed", adminId);
          return false;
        }
      } catch (error) {
        await this.finishAmbiguous(intent, error instanceof ProviderError ? error.kind : "refund_provider_identity_inquiry_failed", adminId);
        return false;
      }
    } else {
      try {
        const identity = await this.gateway.getMerchantIdentity();
        if (!identity.id) { await this.finishAmbiguous(intent, "refund_provider_merchant_identity_unavailable", adminId); return false; }
        const payment = await this.gateway.getPayment(intent.chargeId);
        const checkout = await this.gateway.getCheckoutSession(intent.sessionId);
        if (!providerEvidenceMatches(intent, payment, checkout)) {
          await this.finishAmbiguous(intent, "refund_provider_merchant_evidence_mismatch", adminId);
          return false;
        }
        await this.transaction(async (client) => {
          const current = await this.findRequest(client, intent.requestId, true);
          if (!current || current.leaseToken !== intent.leaseToken || !current.leaseValid || current.providerEnvironment !== intent.providerEnvironment) return;
          await client.query("update refund_requests set provider_merchant_id=$2 where id=$1 and provider_merchant_id is null", [intent.requestId, identity.id]);
        });
      } catch (error) {
        await this.finishAmbiguous(intent, error instanceof ProviderError ? error.kind : "refund_provider_identity_inquiry_failed", adminId);
        return false;
      }
    }

    const providerRefundId = intent.providerRefundId ?? intent.signedProviderRefundId;
    const reconciliationIntent = providerRefundId ? { ...intent, providerRefundId } : intent;
    let result: RefundResult | null = null;
    try {
      result = providerRefundId
        ? await this.gateway.getRefundStatus(providerRefundId)
        : this.gateway.getRefundByCharge
          ? await this.gateway.getRefundByCharge(intent.chargeId)
          : null;
    } catch (error) {
      await this.finishAmbiguous(intent, error instanceof ProviderError ? error.kind : "provider_inquiry_failed", adminId);
      return false;
    }
    if (!result) {
      if (!providerRefundId && intent.dispatchedAt && Date.now() - intent.dispatchedAt.getTime() < BachsRefundIdempotencyWindowMs) {
        return this.recoverDispatchWithProviderIdempotency(intent, adminId);
      }
      await this.finishAmbiguous(reconciliationIntent, "refund_lookup_inconclusive", adminId);
      return false;
    }
    if (!refundIdentityMatches(reconciliationIntent, result)) {
      return this.finishAmbiguous(reconciliationIntent, "provider_refund_mismatch", adminId, result);
    }
    return this.applyProviderResult(reconciliationIntent, result, adminId);
  }

  private async recoverDispatchWithProviderIdempotency(intent: RefundRecord, adminId: number | null): Promise<boolean> {
    const writeScopeMatches = intent.dispatchFeeBearer !== null &&
      intent.providerScopeHash === this.providerScope(intent.dispatchFeeBearer);
    if (!writeScopeMatches) return this.finishAmbiguous(intent, "refund_idempotent_recovery_scope_changed", adminId);
    const canRecover = await this.transaction(async (client) => {
      const current = await this.findRequest(client, intent.requestId, true);
      if (!current || current.leaseToken !== intent.leaseToken || !current.leaseValid || !current.dispatchedAt || current.providerRefundId || current.signedProviderRefundId ||
          current.providerScopeHash !== intent.providerScopeHash || current.dispatchFeeBearer !== intent.dispatchFeeBearer ||
          ["succeeded", "failed", "cancelled"].includes(current.requestStatus)) return false;
      await this.appendRefundEvent(client, current.requestId, current.attemptId, "refund.idempotent_dispatch_recovery_started", "pending", {
        provider: "bachs", providerIdempotencyKey: current.providerIdempotencyKey, dispatchMarkedAt: current.dispatchedAt.toISOString(),
      });
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values ($1,'refund.idempotent_dispatch_recovery_started','refund_request',$2,$3::jsonb)`,
        [adminId, current.requestId, JSON.stringify({ providerIdempotencyKey: current.providerIdempotencyKey })],
      );
      return true;
    });
    if (!canRecover) return false;
    let accepted: RefundResult;
    try {
      accepted = await this.gateway.initiateRefund({ chargeId: intent.chargeId, amountKobo: BigInt(intent.requestAmountKobo), currency: "NGN",
        feeBearer: intent.dispatchFeeBearer!,
        idempotencyKey: intent.providerIdempotencyKey, reference: intent.providerReference, reason: intent.reason ?? undefined, method: intent.paymentMethod });
    } catch (error) {
      if (error instanceof ProviderError && error.code === "INSUFFICIENT_BALANCE") {
        await this.failAfterDefiniteRejection(intent, "bachs_insufficient_balance", adminId);
      } else {
        await this.finishAmbiguous(intent, error instanceof ProviderError ? error.kind : "provider_recovery_write_ambiguous", adminId);
      }
      return error instanceof ProviderError && error.code === "INSUFFICIENT_BALANCE";
    }
    if (!refundIdentityMatches(intent, accepted)) {
      return this.finishAmbiguous(intent, "provider_refund_recovery_mismatch", adminId, accepted);
    }
    return this.applyProviderResult(intent, accepted, adminId);
  }

  async receiveWebhook(rawBody: Buffer, signature: string | undefined, timestamp: string | undefined): Promise<{ received: true }> {
    if (!this.gateway.verifyWebhook(rawBody, signature, timestamp)) throw new BadRequestException({ code: "WEBHOOK_SIGNATURE_INVALID" });
    let payload: unknown;
    try { payload = JSON.parse(rawBody.toString("utf8")) as unknown; } catch { throw new BadRequestException({ code: "WEBHOOK_PAYLOAD_INVALID" }); }
    const event = this.gateway.normalizeRefundEvent?.(payload);
    if (!event || !event.eventId || !event.type.startsWith("refund.")) throw new BadRequestException({ code: "WEBHOOK_PAYLOAD_INVALID" });
    const bodyHash = sha256(rawBody);
    const claimToken = randomUUID();
    const eventRow = await this.transaction(async (client) => {
      type WebhookMatch = { requestId: string; attemptId: string; status: RefundStatus; dispatchedAt: Date | null; providerRefundId: string | null; reference: string | null; chargeId: string | null };
      const selectMatch = `select rr.id as "requestId",ra.id as "attemptId",rr.status,ra.dispatched_at as "dispatchedAt",
          ra.provider_refund_id as "providerRefundId",ra.provider_reference as reference,ra.provider_charge_id as "chargeId"
        from refund_attempts ra join refund_requests rr on rr.id=ra.refund_request_id where ra.provider='bachs'`;
      const queryMatch = (sql: string, params: unknown[]) => client.query<WebhookMatch>(sql, params);
      let candidates: WebhookMatch[] = [];
      if (event.providerRefundId) candidates = (await queryMatch(`${selectMatch} and ra.provider_refund_id=$1`, [event.providerRefundId])).rows;
      if (candidates.length === 0 && event.reference) {
        candidates = (await queryMatch(`${selectMatch} and ra.provider_reference=$1 and ($2::varchar is null or ra.provider_charge_id=$2)
          and ($3::text is null or ra.provider_refund_id is null or ra.provider_refund_id=$3)`,
        [event.reference, event.chargeId ?? null, event.providerRefundId ?? null])).rows;
      }
      if (candidates.length === 0 && !event.providerRefundId && !event.reference && event.chargeId) {
        candidates = (await queryMatch(`${selectMatch} and ra.provider_charge_id=$1 limit 2`, [event.chargeId])).rows;
      }
      const candidate = candidates.length === 1 ? candidates[0] : undefined;
      const match = candidate && (!event.providerRefundId || !candidate.providerRefundId || candidate.providerRefundId === event.providerRefundId) &&
        (!event.reference || candidate.reference === event.reference) && (!event.chargeId || candidate.chargeId === event.chargeId) ? candidate : undefined;
      const attempt = match ? await this.findRequest(client, match.requestId, true) : null;
      const insertedEvent = await client.query<{ id: number; processingStatus: string; attemptedAt: Date | null }>(
        `insert into provider_webhook_events (provider,provider_event_id,event_type,payload_sha256,signature_verified_at,
          provider_charge_id,processing_status)
         values ('bachs',$1,$2,$3,clock_timestamp(),$4,'received') on conflict (provider,provider_event_id) do update
           set provider_event_id=excluded.provider_event_id returning id,processing_status as "processingStatus",processing_attempted_at as "attemptedAt"`,
        [event.eventId, event.type, bodyHash, event.chargeId ?? null],
      );
      const webhook = insertedEvent.rows[0];
      if (webhook?.processingStatus === "processing" && webhook.attemptedAt &&
          Date.now() - webhook.attemptedAt.getTime() < REFUND_LEASE_SECONDS * 1000) return { retryable: true as const };
      if (!attempt || !match || webhook?.processingStatus === "processed" || webhook?.processingStatus === "ignored") return null;
      const lockedProviderRefundId = attempt.providerRefundId ?? attempt.signedProviderRefundId;
      const lockedIdentityMatches = (!event.providerRefundId || !lockedProviderRefundId || event.providerRefundId === lockedProviderRefundId) &&
        (!event.reference || event.reference === attempt.providerReference) && (!event.chargeId || event.chargeId === attempt.chargeId);
      if (!lockedIdentityMatches) {
        await client.query("update provider_webhook_events set processing_status='ignored',processed_at=clock_timestamp(),processing_claim_token=null,failure_code='refund_identity_changed' where id=$1", [webhook.id]);
        return null;
      }
      await client.query(
        `insert into refund_events (refund_request_id,refund_attempt_id,event_type,provider_event_id,payload_sha256,signature_verified_at,status,details)
         values ($1,$2,'provider.refund_hint',$3,$4,clock_timestamp(),$5,$6::jsonb) on conflict (provider_event_id) where provider_event_id is not null do nothing`,
        [match.requestId, match.attemptId, event.eventId, bodyHash, match.status,
          JSON.stringify({ type: event.type, providerRefundId: event.providerRefundId ?? null, chargeId: event.chargeId ?? null,
            reference: event.reference ?? null, requestedAmount: event.requestedAmount ?? null, refundedAmount: event.refundedAmount ?? null,
            feeAmount: event.feeAmount ?? null, feeBearer: event.feeBearer ?? null })],
      );
      await client.query("update provider_webhook_events set processing_status='processing',processing_attempted_at=clock_timestamp(),processing_claim_token=$2 where id=$1", [webhook?.id, claimToken]);
      return { requestId: match.requestId, status: attempt.requestStatus, eventId: event.eventId, webhookId: webhook!.id,
        claimToken, dispatched: attempt.dispatchedAt !== null };
    });
    if (eventRow?.retryable) throw new ServiceUnavailableException({ code: "REFUND_WEBHOOK_RETRY" });
    if (eventRow) {
      const inquiryRequired = eventRow.dispatched && !["succeeded", "failed", "cancelled"].includes(eventRow.status);
      const inquiryRan = inquiryRequired
        ? await this.reconcile(eventRow.requestId, null)
        : eventRow.dispatched;
      const outcome = inquiryRan && inquiryRequired
        ? await this.poolOrThrow().query<{ status: RefundStatus }>("select status from refund_requests where id=$1", [eventRow.requestId])
        : null;
      const terminal = !inquiryRequired || ["succeeded", "failed", "cancelled"].includes(outcome?.rows[0]?.status ?? "");
      if (inquiryRan && terminal) {
        const completed = await this.poolOrThrow().query(
          "update provider_webhook_events set processing_status='processed',processed_at=clock_timestamp(),processing_claim_token=null,failure_code=null where id=$1 and processing_status='processing' and processing_claim_token=$2 returning id",
          [eventRow.webhookId, eventRow.claimToken],
        );
        if ((completed.rowCount ?? 0) !== 1) throw new ServiceUnavailableException({ code: "REFUND_WEBHOOK_RETRY" });
      } else {
        await this.poolOrThrow().query(
          "update provider_webhook_events set processing_status='received',processing_attempted_at=null,processing_claim_token=null where id=$1 and processing_status='processing' and processing_claim_token=$2",
          [eventRow.webhookId, eventRow.claimToken],
        );
        if (inquiryRequired) throw new ServiceUnavailableException({ code: "REFUND_WEBHOOK_RETRY" });
      }
    }
    return { received: true };
  }

  private async dispatch(intent: RefundRecord, adminId: number | null): Promise<void> {
    const token = randomUUID();
    const claimed = await this.transaction(async (client) => {
      const current = await this.findRequest(client, intent.requestId, true);
      if (!current || current.requestStatus !== "requested" || current.dispatchedAt || current.requestHash !== intent.requestHash || current.providerScopeHash !== this.providerScope("org")) return null;
      const claim = await client.query(
        `update refund_attempts set reconcile_lease_token=$2,reconcile_lease_until=clock_timestamp()+($3::int*interval '1 second')
         where id=$1 and status='requested' and dispatched_at is null and (reconcile_lease_token is null or reconcile_lease_until<clock_timestamp()) returning id`,
        [current.attemptId, token, REFUND_LEASE_SECONDS],
      );
      return (claim.rowCount ?? 0) === 1 ? { ...current, leaseToken: token, leaseValid: true } : null;
    });
    if (!claimed) return;
    if (claimed.liveChargeId !== claimed.chargeId) {
      await this.failUnsent(claimed, "refund_charge_reference_changed", adminId);
      return;
    }

    let dispatchIntent: RefundRecord = claimed;
    try {
      if (dispatchIntent.providerEnvironment !== this.currentProviderEnvironment()) {
        await this.failUnsent(dispatchIntent, "refund_provider_environment_changed", adminId);
        return;
      }
      const identity = await this.gateway.getMerchantIdentity();
      if (dispatchIntent.providerMerchantId && dispatchIntent.providerMerchantId !== identity.id) {
        await this.failUnsent(dispatchIntent, "refund_provider_merchant_changed", adminId);
        return;
      }
      const bound = await this.transaction(async (client) => {
        const current = await this.findRequest(client, dispatchIntent.requestId, true);
        if (!current || current.leaseToken !== token || !current.leaseValid || current.dispatchedAt || current.requestStatus !== "requested" ||
            current.providerEnvironment !== this.currentProviderEnvironment() || (current.providerMerchantId && current.providerMerchantId !== identity.id)) return null;
        if (!current.providerMerchantId) {
          await client.query("update refund_requests set provider_merchant_id=$2,updated_at=clock_timestamp() where id=$1 and provider_merchant_id is null", [current.requestId, identity.id]);
          await this.appendRefundEvent(client, current.requestId, current.attemptId, "refund.provider_merchant_bound", "requested", {
            merchantId: identity.id, environment: current.providerEnvironment,
          });
        }
        return { ...current, providerMerchantId: identity.id };
      });
      if (!bound) return;
      dispatchIntent = bound;
    } catch (error) {
      const reason = error instanceof ProviderError ? error.kind : "provider_identity_inquiry_failed";
      if (error instanceof ProviderError && ["permission", "validation", "terminal", "configuration"].includes(error.kind)) {
        await this.failUnsent(dispatchIntent, reason, adminId);
      } else {
        await this.retryPreflight(dispatchIntent, reason, adminId);
      }
      return;
    }

    let providerPayment;
    let providerCheckout;
    try {
      providerPayment = await this.gateway.getPayment(dispatchIntent.chargeId);
      providerCheckout = await this.gateway.getCheckoutSession(dispatchIntent.sessionId);
    } catch (error) {
      const reason = error instanceof ProviderError ? error.kind : "provider_payment_inquiry_failed";
      if (error instanceof ProviderError && ["permission", "validation", "terminal", "configuration"].includes(error.kind)) {
        await this.failUnsent(claimed, reason, adminId);
      } else {
        await this.retryPreflight(claimed, reason, adminId);
      }
      return;
    }
    if (!providerEvidenceMatches(claimed, providerPayment, providerCheckout)) {
      await this.failUnsent(claimed, "refund_eligibility_not_verified", adminId);
      return;
    }

    const marked = await this.transaction(async (client) => {
      const current = await this.findRequest(client, claimed.requestId, true);
      if (!current || current.requestStatus !== "requested" || current.leaseToken !== token || !current.leaseValid || current.providerScopeHash !== this.providerScope("org")) return false;
      const update = await client.query(
        `update refund_attempts set dispatched_at=clock_timestamp(),status='pending',provider_amount=$2,dispatch_fee_bearer='org',
           reconcile_lease_until=clock_timestamp()+($4::int*interval '1 second')
         where id=$1 and status='requested' and dispatched_at is null and reconcile_lease_token=$3 and reconcile_lease_until>clock_timestamp() returning id`,
        [current.attemptId, current.requestedAmount, token, REFUND_LEASE_SECONDS],
      );
      if ((update.rowCount ?? 0) !== 1) return false;
      await client.query("update refund_requests set status='pending',updated_at=clock_timestamp() where id=$1", [current.requestId]);
      await this.appendRefundEvent(client, current.requestId, current.attemptId, "refund.dispatch_started", "pending", { provider: "bachs", currency: "NGN" });
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values ($1,'refund.provider_dispatch_started','refund_request',$2,$3::jsonb)`,
        [adminId, current.requestId, JSON.stringify({ amountKobo: current.requestAmountKobo, currency: "NGN" })],
      );
      return true;
    });
    if (!marked) return;

    let accepted: RefundResult;
    try {
      accepted = await this.gateway.initiateRefund({ chargeId: dispatchIntent.chargeId, amountKobo: BigInt(dispatchIntent.requestAmountKobo),
        currency: "NGN", feeBearer: "org", idempotencyKey: dispatchIntent.providerIdempotencyKey, reference: dispatchIntent.providerReference,
        reason: dispatchIntent.reason ?? undefined, method: dispatchIntent.paymentMethod });
    } catch (error) {
      if (error instanceof ProviderError && ["permission", "validation", "terminal", "configuration"].includes(error.kind)) {
        await this.failAfterDefiniteRejection(claimed, error.code === "INSUFFICIENT_BALANCE" ? "bachs_insufficient_balance" : error.kind, adminId);
      } else {
        await this.setAttemptAmbiguous(claimed, error instanceof ProviderError ? error.kind : "provider_write_ambiguous", adminId);
      }
      await this.reconcile(claimed.requestId, adminId);
      return;
    }
    const saved = await this.transaction(async (client) => {
      const current = await this.findRequest(client, claimed.requestId, true);
      if (!current || current.leaseToken !== token || !current.leaseValid || current.requestStatus === "succeeded") return false;
      const responseIdentityMatches = refundIdentityMatches(current, accepted);
      await client.query(
        `update refund_attempts set provider_refund_id=coalesce(nullif($2,''),provider_refund_id),
           provider_amount=case when $8 then coalesce($3,provider_amount) else provider_amount end,
           refunded_amount=case when $8 then coalesce($4,refunded_amount) else refunded_amount end,
           provider_fee_amount=case when $8 then coalesce($5,provider_fee_amount) else provider_fee_amount end,
           provider_fee_bearer=case when $8 then coalesce($6,provider_fee_bearer) else provider_fee_bearer end,
           failure_code=null,reconcile_lease_token=null,reconcile_lease_until=null
         where id=$1 and reconcile_lease_token=$7`,
        [current.attemptId, responseIdentityMatches ? accepted.providerRefundId : "", safeProviderAmount(accepted.requestedAmount ?? accepted.amount),
          safeProviderAmount(accepted.refundedAmount), safeProviderAmount(accepted.feeAmount), safeFeeBearer(accepted.feeBearer), token, responseIdentityMatches],
      );
      if (!responseIdentityMatches) await this.appendRefundEvent(client, current.requestId, current.attemptId, "provider.refund_acknowledgment_mismatch", "pending", {
        providerRefundId: accepted.providerRefundId || null, chargeId: accepted.chargeId ?? null, reference: accepted.reference ?? null,
        requestedAmount: accepted.requestedAmount ?? null, refundedAmount: accepted.refundedAmount ?? null,
        currency: accepted.currency ?? null, feeAmount: accepted.feeAmount ?? null, feeBearer: accepted.feeBearer ?? null,
      });
      if (responseIdentityMatches && accepted.feeBearer && current.dispatchFeeBearer && accepted.feeBearer !== current.dispatchFeeBearer) {
        await this.appendRefundEvent(client, current.requestId, current.attemptId, "provider.refund_fee_policy_mismatch", "pending", {
          providerRefundId: accepted.providerRefundId, dispatchedFeeBearer: current.dispatchFeeBearer, reportedFeeBearer: accepted.feeBearer,
        });
      }
      return true;
    });
    if (saved) await this.reconcile(claimed.requestId, adminId);
  }

  private async applyProviderResult(intent: RefundRecord, result: RefundResult, adminId: number | null): Promise<boolean> {
    const requested = parseNgnDecimal(result.requestedAmount);
    const refunded = parseNgnDecimal(result.refundedAmount);
    const fee = parseNgnDecimal(result.feeAmount);
    const feeBearer = result.feeBearer;
    const failedHasNoPayout = result.refundedAmount == null || refunded === 0n;
    const expectedFeeBearer = intent.dispatchFeeBearer;
    const feePolicyMatches = expectedFeeBearer !== null && feeBearer === expectedFeeBearer;
    const currencyMatches = result.currency === "NGN" || (result.currency === undefined && result.currencyPresent !== true && intent.paymentCurrency === "NGN");
    const successAmountMatches = feePolicyMatches && (intent.feePolicyVersion === 1 && expectedFeeBearer === "org"
      ? refunded === BigInt(intent.requestAmountKobo)
      : fee !== null && (expectedFeeBearer === "org"
        ? fee === 0n && refunded === BigInt(intent.requestAmountKobo)
        : fee <= BigInt(intent.requestAmountKobo) && refunded === BigInt(intent.requestAmountKobo) - fee));
    let next: RefundStatus;
    let failureCode: string | null = null;
    if (result.status === "succeeded" && currencyMatches && requested === BigInt(intent.requestAmountKobo) && successAmountMatches) next = "succeeded";
    else if (result.status === "failed" && feePolicyMatches && failedHasNoPayout && requested === BigInt(intent.requestAmountKobo)) next = "failed";
    else if (result.status === "pending" && feePolicyMatches && requested === BigInt(intent.requestAmountKobo)) next = "pending";
    else { next = "ambiguous"; failureCode = "provider_refund_amount_or_status_mismatch"; }
    return this.transaction(async (client) => {
      const current = await this.findRequest(client, intent.requestId, true);
      if (!current || current.leaseToken !== intent.leaseToken || !current.leaseValid) return false;
      if (current.requestStatus === "succeeded") return true;
      if (current.requestStatus === "failed" && next !== "failed") return false;
      await client.query(
        `update refund_attempts set status=$2,provider_refund_id=coalesce(nullif($3,''),provider_refund_id),
           provider_amount=coalesce($4,provider_amount),refunded_amount=coalesce($5,refunded_amount),provider_currency=coalesce($9,provider_currency),
           provider_fee_amount=coalesce($6,provider_fee_amount),provider_fee_bearer=coalesce($7,provider_fee_bearer),
           failure_code=$8,confirmed_at=case when $10 then clock_timestamp() else confirmed_at end,
           reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$11`,
        [current.attemptId, next, result.providerRefundId, safeProviderAmount(result.requestedAmount ?? result.amount),
          safeProviderAmount(result.refundedAmount), safeProviderAmount(result.feeAmount), safeFeeBearer(result.feeBearer), failureCode,
           result.currency ?? (currencyMatches ? intent.paymentCurrency : null), next === "succeeded" || next === "failed", intent.leaseToken],
      );
      await client.query("update refund_requests set status=$2,updated_at=clock_timestamp() where id=$1", [current.requestId, next]);
      await this.appendRefundEvent(client, current.requestId, current.attemptId, `provider.refund_${next}`, next, {
        providerRefundId: result.providerRefundId || null, chargeId: result.chargeId ?? null, reference: result.reference ?? null,
        requestedAmount: result.requestedAmount ?? result.amount, refundedAmount: result.refundedAmount ?? null,
        currency: "NGN", feeAmount: result.feeAmount ?? null, feeBearer: result.feeBearer ?? null,
      });
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values ($1,$2,'refund_request',$3,$4::jsonb)`,
        [adminId, `refund.${next}`, current.requestId, JSON.stringify({ providerRefundId: result.providerRefundId || null,
          amountKobo: current.requestAmountKobo, refundedAmount: result.refundedAmount ?? null, currency: "NGN", failureCode })],
      );
      return true;
    });
  }

  private async finishAmbiguous(intent: RefundRecord, reason: string, adminId: number | null, result?: RefundResult): Promise<boolean> {
    return this.setAttemptAmbiguous(intent, reason, adminId, result);
  }

  private async setAttemptAmbiguous(intent: RefundRecord, reason: string, adminId: number | null, result?: RefundResult): Promise<boolean> {
    return this.transaction(async (client) => {
      const current = await this.findRequest(client, intent.requestId, true);
      if (!current || current.leaseToken !== intent.leaseToken || !current.leaseValid) return false;
      if (["succeeded", "failed", "cancelled"].includes(current.requestStatus)) return true;
      const trustedRefundId = result && refundIdentityMatches(current, result) ? result.providerRefundId : "";
      await client.query(
        `update refund_attempts set status='ambiguous',provider_refund_id=coalesce(nullif($2,''),provider_refund_id),
           failure_code=$3,reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$4`,
        [current.attemptId, trustedRefundId, safeCode(reason), intent.leaseToken],
      );
      await client.query("update refund_requests set status='ambiguous',updated_at=clock_timestamp() where id=$1", [current.requestId]);
      await this.appendRefundEvent(client, current.requestId, current.attemptId, "refund.outcome_ambiguous", "ambiguous", {
        failureCode: safeCode(reason), providerRefundId: result?.providerRefundId ?? null,
        chargeId: result?.chargeId ?? null, reference: result?.reference ?? null,
        requestedAmount: result?.requestedAmount ?? null, refundedAmount: result?.refundedAmount ?? null,
      });
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values ($1,'refund.outcome_ambiguous','refund_request',$2,$3::jsonb)`,
        [adminId, current.requestId, JSON.stringify({ failureCode: safeCode(reason) })],
      );
      return true;
    });
  }

  private async failUnsent(intent: RefundRecord, reason: string, adminId: number | null): Promise<void> {
    await this.finishFailed(intent, reason, adminId, false);
  }

  private canRetireUndispatchedIntent(intent: RefundRecord): boolean {
    return intent.requestStatus === "requested" && !intent.dispatchedAt && !intent.leaseValid;
  }

  private async retireUndispatchedIntent(client: Queryable, intent: RefundRecord, adminId: number): Promise<boolean> {
    const retiredAttempt = await client.query(
      `update refund_attempts set status='failed',failure_code='provider_scope_changed_before_dispatch',confirmed_at=clock_timestamp(),
         reconcile_lease_token=null,reconcile_lease_until=null
       where id=$1 and status='requested' and dispatched_at is null
         and (reconcile_lease_until is null or reconcile_lease_until<=clock_timestamp()) returning id`, [intent.attemptId],
    );
    if ((retiredAttempt.rowCount ?? 0) !== 1) return false;
    const retiredRequest = await client.query(
      "update refund_requests set status='cancelled',updated_at=clock_timestamp() where id=$1 and status='requested' returning id", [intent.requestId],
    );
    if ((retiredRequest.rowCount ?? 0) !== 1) throw new InternalServerErrorException();
    await this.appendRefundEvent(client, intent.requestId, intent.attemptId, "refund.cancelled_before_dispatch", "cancelled", {
      failureCode: "provider_scope_changed_before_dispatch", dispatched: false,
    });
    await client.query(
      `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
       values ($1,'refund.cancelled_before_dispatch','refund_request',$2,$3::jsonb)`,
      [adminId, intent.requestId, JSON.stringify({ failureCode: "provider_scope_changed_before_dispatch", dispatched: false })],
    );
    return true;
  }

  private async retryPreflight(intent: RefundRecord, reason: string, adminId: number | null): Promise<void> {
    await this.transaction(async (client) => {
      const current = await this.findRequest(client, intent.requestId, true);
      if (!current || current.leaseToken !== intent.leaseToken || !current.leaseValid || current.dispatchedAt) return;
      await client.query(
        `update refund_attempts set failure_code=$2,reconcile_lease_token=null,reconcile_lease_until=null
         where id=$1 and status='requested' and dispatched_at is null and reconcile_lease_token=$3`,
        [current.attemptId, safeCode(reason), intent.leaseToken],
      );
      await this.appendRefundEvent(client, current.requestId, current.attemptId, "refund.preflight_retryable", "requested", {
        failureCode: safeCode(reason), dispatched: false,
      });
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values ($1,'refund.preflight_retryable','refund_request',$2,$3::jsonb)`,
        [adminId, current.requestId, JSON.stringify({ failureCode: safeCode(reason), dispatched: false })],
      );
    });
  }

  private async failAfterDefiniteRejection(intent: RefundRecord, reason: string, adminId: number | null): Promise<void> {
    await this.finishFailed(intent, reason, adminId, true);
  }

  private async finishFailed(intent: RefundRecord, reason: string, adminId: number | null, dispatched: boolean): Promise<void> {
    await this.transaction(async (client) => {
      const current = await this.findRequest(client, intent.requestId, true);
      if (!current || current.leaseToken !== intent.leaseToken || !current.leaseValid) return;
      if (dispatched && current.dispatchedAt && reason !== "bachs_insufficient_balance") {
        await client.query(`update refund_attempts set status='ambiguous',failure_code=$2,reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$3`, [current.attemptId, safeCode(reason), intent.leaseToken]);
        await client.query("update refund_requests set status='ambiguous',updated_at=clock_timestamp() where id=$1", [current.requestId]);
        await this.appendRefundEvent(client, current.requestId, current.attemptId, "refund.write_rejected_ambiguous", "ambiguous", { failureCode: safeCode(reason) });
        return;
      }
      await client.query(`update refund_attempts set status='failed',failure_code=$2,confirmed_at=clock_timestamp(),reconcile_lease_token=null,reconcile_lease_until=null where id=$1 and reconcile_lease_token=$3`, [current.attemptId, safeCode(reason), intent.leaseToken]);
      await client.query("update refund_requests set status='failed',updated_at=clock_timestamp() where id=$1", [current.requestId]);
      await this.appendRefundEvent(client, current.requestId, current.attemptId, "refund.failed_without_payout", "failed", { failureCode: safeCode(reason) });
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values ($1,'refund.failed','refund_request',$2,$3::jsonb)`,
        [adminId, current.requestId, JSON.stringify({ failureCode: safeCode(reason), dispatched })],
      );
    });
  }

  private async findByIdempotencyKey(client: Queryable, key: string, lock: boolean): Promise<RefundRecord | null> {
    const row = (await client.query<{ id: string }>("select id from refund_requests where idempotency_key=$1", [key])).rows[0];
    return row ? this.findRequest(client, row.id, lock) : null;
  }

  private async findRequest(client: Queryable, requestId: string, lock: boolean): Promise<RefundRecord | null> {
    if (lock) {
      const parent = (await client.query<{ paymentAttemptId: string }>(
        "select payment_attempt_id as \"paymentAttemptId\" from refund_requests where id=$1", [requestId],
      )).rows[0];
      if (!parent) return null;
      await client.query("select id from payment_attempts where id=$1 for update", [parent.paymentAttemptId]);
    }
    const row = (await client.query<RefundRecord>(
      `select rr.id as "requestId",rr.payment_attempt_id as "paymentAttemptId",o.order_reference as "orderReference",
              pa.provider_reference as "liveChargeId",ra.provider_charge_id as "chargeId",
              o.product_total_kobo::text as "productAmountKobo",pa.status as "paymentStatus",pa.provider_currency as "paymentCurrency",
              pa.provider as "paymentProvider",pa.provider_session_id as "sessionId",
              pa.provider_amount_paid as "collectedAmount",pa.provider_payment_method as "paymentMethod",
              coalesce(pa.provider_is_refundable,false) as "paymentRefundable",pa.confirmed_at as "paymentConfirmedAt",
              rr.amount_kobo::text as "requestAmountKobo",rr.status as "requestStatus",rr.request_hash as "requestHash",
              rr.provider_scope_hash as "providerScopeHash",rr.provider_merchant_id as "providerMerchantId",
              rr.provider_environment as "providerEnvironment",rr.reason,ra.id as "attemptId",ra.provider_reference as "providerReference",
              ra.provider_idempotency_key as "providerIdempotencyKey",ra.provider_refund_id as "providerRefundId",
              (select re.details->>'providerRefundId' from refund_events re where re.refund_attempt_id=ra.id
                and re.event_type='provider.refund_hint' and nullif(re.details->>'providerRefundId','') is not null
                order by re.recorded_at desc,re.id desc limit 1) as "signedProviderRefundId",
              ra.status as "attemptStatus",ra.requested_amount as "requestedAmount",ra.provider_fee_bearer as "providerFeeBearer",
               ra.dispatch_fee_bearer as "dispatchFeeBearer",ra.fee_policy_version as "feePolicyVersion",ra.dispatched_at as "dispatchedAt",
              ra.reconcile_lease_token as "leaseToken",(ra.reconcile_lease_until>clock_timestamp()) as "leaseValid"
       from refund_requests rr join payment_attempts pa on pa.id=rr.payment_attempt_id join orders o on o.id=pa.order_id
        join refund_attempts ra on ra.refund_request_id=rr.id where rr.id=$1 ${lock ? "for update of rr,ra" : ""}`,
      [requestId],
    )).rows[0];
    return row ?? null;
  }

  private async appendRefundEvent(client: Queryable, requestId: string, attemptId: string, eventType: string, status: RefundStatus, details: Record<string, unknown>): Promise<void> {
    await client.query("insert into refund_events (refund_request_id,refund_attempt_id,event_type,status,details) values ($1,$2,$3,$4,$5::jsonb)",
      [requestId, attemptId, eventType, status, JSON.stringify(details)]);
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.poolOrThrow().connect();
    try { await client.query("begin"); const result = await work(client); await client.query("commit"); return result; }
    catch (error) { await client.query("rollback"); throw error; }
    finally { client.release(); }
  }

  private poolOrThrow(): Pool {
    if (!this.pool) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.pool;
  }

  private providerScope(feeBearer: "org" | "customer"): string {
    const key = process.env.BACHS_API_KEY;
    if (!key) throw new ServiceUnavailableException({ code: "REFUND_PROVIDER_UNAVAILABLE" });
    const environment = this.currentProviderEnvironment();
    return sha256(`bachs:${environment}:${key}:${feeBearer}`);
  }

  private currentProviderEnvironment(): "sandbox" | "production" {
    return process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox";
  }

  private assertSameIntent(prior: RefundRecord, requestHash: string): RefundRecord {
    if (prior.requestHash !== requestHash) throw new ConflictException({ code: "IDEMPOTENCY_KEY_REUSED" });
    return prior;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_-]{16,160}$/;

function decodeReviewCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  return decodeUuidCursor(cursor, "REFUND_REVIEW_CURSOR_INVALID");
}

function decodeUuidCursor(cursor: string | undefined, code: string): string | null {
  if (cursor === undefined) return null;
  if (cursor.length > 80 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new BadRequestException({ code });
  let decoded: string;
  try { decoded = Buffer.from(cursor, "base64url").toString("utf8"); }
  catch { throw new BadRequestException({ code }); }
  if (!UUID_PATTERN.test(decoded) || Buffer.from(decoded).toString("base64url") !== cursor) throw new BadRequestException({ code });
  return decoded.toLowerCase();
}

function encodeReviewCursor(id: string): string {
  return Buffer.from(id).toString("base64url");
}

function safePositiveKobo(value: string): bigint | null {
  if (!/^[1-9][0-9]{0,14}$/.test(value)) return null;
  const amount = BigInt(value);
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? amount : null;
}

function isStoredRefundEligible(payment: {
  paymentStatus: string; provider: string; orderCurrency: string; amountKobo: string; providerCurrency: string | null;
  providerAmountPaid: string | null; providerPaymentMethod: string | null; providerRefundable: boolean | null;
  providerReference: string | null; providerSessionId: string | null; confirmedAt: Date | null; productAmountKobo: string;
}): boolean {
  try {
    assertStoredEligibility({
      status: payment.paymentStatus, provider: payment.provider, orderCurrency: payment.orderCurrency,
      amountKobo: payment.amountKobo, providerCurrency: payment.providerCurrency,
      providerAmountPaid: payment.providerAmountPaid, providerPaymentMethod: payment.providerPaymentMethod,
      providerRefundable: payment.providerRefundable, providerReference: payment.providerReference,
      providerSessionId: payment.providerSessionId, confirmedAt: payment.confirmedAt, productAmountKobo: payment.productAmountKobo,
    }, 1n);
    return true;
  } catch {
    return false;
  }
}

function assertStoredEligibility(payment: {
  status: string; provider: string; orderCurrency: string; amountKobo: string; providerCurrency: string | null;
  providerAmountPaid: string | null; providerPaymentMethod: string | null; providerRefundable: boolean | null;
  providerReference: string | null; providerSessionId: string | null; confirmedAt: Date | null; productAmountKobo: string;
}, requestAmount: bigint): void {
  const paid = parseNgnDecimal(payment.providerAmountPaid);
  const productAmount = parsePositiveKobo(payment.productAmountKobo);
  const persistedAmount = parsePositiveKobo(payment.amountKobo);
  if (!(["succeeded", "on_hold"].includes(payment.status)) || payment.provider !== "bachs" || payment.orderCurrency !== "NGN" ||
      payment.providerCurrency !== "NGN" || payment.providerRefundable !== true || !["NGN_CARD", "card"].includes(payment.providerPaymentMethod ?? "") ||
      !payment.providerReference || !payment.providerSessionId || !payment.confirmedAt || paid === null || paid <= 0n ||
      productAmount !== persistedAmount || requestAmount > productAmount || requestAmount > paid) {
    throw new ConflictException({ code: "REFUND_NOT_ELIGIBLE" });
  }
}

function providerEvidenceMatches(intent: RefundRecord, payment: { paymentId: string; checkoutId?: string; status: string; refundable?: boolean; currency?: string; paymentMethod?: string; amount?: string; amountPaid?: string; feeAmount?: string; feeCurrency?: string; merchantBearsCost?: boolean; feePaidBy?: string | null }, checkout: { checkoutId: string; status: string; paymentStatus: string; reference?: string; amount?: string; currency?: string; chargeId?: string; chargeStatus?: string; chargeAmount?: string; chargeCurrency?: string }): boolean {
  const paidAmount = parseNgnDecimal(payment.amountPaid);
  const paymentAmount = parseNgnDecimal(payment.amount);
  const chargeAmount = parseNgnDecimal(checkout.chargeAmount);
  return payment.paymentId === intent.chargeId && payment.checkoutId === intent.sessionId && payment.status.toLowerCase() === "succeeded" &&
    payment.refundable === true && payment.currency === "NGN" && ["NGN_CARD", "card"].includes(payment.paymentMethod ?? "") &&
    paidAmount !== null && paymentAmount === paidAmount && validPaidAmount(payment, BigInt(intent.productAmountKobo)) && paidAmount >= BigInt(intent.requestAmountKobo) &&
    checkout.checkoutId === intent.sessionId && checkout.status.toLowerCase() === "completed" && checkout.paymentStatus.toLowerCase() === "succeeded" &&
    checkout.reference === intent.orderReference && checkout.currency === "NGN" && parseNgnDecimal(checkout.amount) === BigInt(intent.productAmountKobo) &&
    checkout.chargeId === intent.chargeId && checkout.chargeStatus?.toLowerCase() === "succeeded" && checkout.chargeCurrency === "NGN" && chargeAmount === paidAmount;
}

function refundIdentityMatches(intent: RefundRecord, result: RefundResult): boolean {
  const expectedProviderRefundId = intent.providerRefundId ?? intent.signedProviderRefundId;
  return result.providerRefundId.length > 0 && (!expectedProviderRefundId || result.providerRefundId === expectedProviderRefundId) &&
    result.chargeId === intent.chargeId && result.reference === intent.providerReference &&
    (result.currency === "NGN" || (result.currency === undefined && result.currencyPresent !== true && intent.paymentCurrency === "NGN"));
}

function parsePositiveKobo(input: string): bigint {
  if (!/^[1-9][0-9]{0,14}$/.test(input)) throw new BadRequestException({ code: "REFUND_AMOUNT_INVALID" });
  const amount = BigInt(input);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new BadRequestException({ code: "REFUND_AMOUNT_INVALID" });
  return amount;
}

function parseNgnDecimal(value: string | null | undefined): bigint | null {
  if (!value || !/^(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function safeProviderAmount(value: string | null | undefined): string | null {
  const kobo = parseNgnDecimal(value);
  return kobo === null || kobo > BigInt(Number.MAX_SAFE_INTEGER) ? null : koboToDecimal(kobo);
}

function safeFeeBearer(value: string | null | undefined): "org" | "customer" | null {
  return value === "org" || value === "customer" ? value : null;
}

function koboToDecimal(kobo: bigint): string { return `${kobo / 100n}.${(kobo % 100n).toString().padStart(2, "0")}`; }
function sha256(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }
function safeCode(value: string): string { return value.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 80); }
