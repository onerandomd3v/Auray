import { HttpException, Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { Pool, PoolClient } from "pg";
import { DATABASE_POOL } from "../database/readiness.js";
import { ProviderError } from "../providers/contracts.js";
import { customerOrderPaymentStateSql } from "../commerce/order-payment-state.sql.js";
import { financialFactsSql } from "../reporting/financial-facts.js";
import { isAssignedCountryCode } from "@auray/geography/countries";
import { normalizeSubdivision } from "@auray/geography/subdivisions";
import { createOtpMac, decryptDeliveryMaterial, encryptDeliveryMaterial, hashSecret, parseCustomerBffKeyring, parseCustomerKeyring, randomToken, safeEqualHex, verifyClientIpSignature } from "./customer-auth-crypto.js";

const RESEND_SECONDS = 60;
const MAX_ACTIVE_CHALLENGES = 3;
const OTP_PROCESSING_LEASE_SECONDS = 60;
export const CUSTOMER_CHALLENGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CUSTOMER_ORDER_REFERENCE_PATTERN = /^[A-Za-z0-9-]{1,40}$/;
const DELIVERY_HARD_LIMIT_15M = 100;
const DELIVERY_HARD_LIMIT_1D = 1_000;
const MIN_OTP_SEND_WINDOW_SECONDS = 35;

type Environment = NodeJS.ProcessEnv;
export const CUSTOMER_AUTH_ENV = Symbol("CUSTOMER_AUTH_ENV");
export interface CustomerAuthRequest { headers: Record<string, string | string[] | undefined>; }
export interface CustomerAuthSessionResult { sessionBearer: string; csrfToken: string; expiresAt: string; }

export function customerRefundProjection(isNgNCard: boolean, capturedKobo: string, confirmedKobo: string, requestStatus: unknown, requestedKobo: unknown) {
  if (!isNgNCard) return { status: "manual_support", amountConfirmedKobo: "0", estimatedArrival: null, request: null };
  if (!/^\d+$/.test(capturedKobo) || !/^\d+$/.test(confirmedKobo)) return { status: "confirming", amountConfirmedKobo: "0", estimatedArrival: null, request: null };
  const captured = BigInt(capturedKobo);
  const confirmed = BigInt(confirmedKobo);
  if (confirmed > captured) return { status: "confirming", amountConfirmedKobo: "0", estimatedArrival: null, request: null };
  const amountConfirmedKobo = confirmed.toString();
  const estimatedArrival = confirmed > 0n ? "5–7 working days" as const : null;
  const requestAmount = typeof requestedKobo === "string" && /^\d+$/.test(requestedKobo) ? requestedKobo : null;
  const request = requestStatus === "requested" || requestStatus === "pending" ? { status: "pending" as const, amountRequestedKobo: requestAmount }
    : requestStatus === "ambiguous" ? { status: "confirming" as const, amountRequestedKobo: requestAmount }
      : requestStatus === "failed" || requestStatus === "cancelled" ? { status: "not_completed" as const, amountRequestedKobo: null } : null;
  if (request?.status === "confirming") return { status: confirmed >= captured && captured > 0n ? "confirming" : confirmed > 0n ? "partially_refunded" : "confirming", amountConfirmedKobo, estimatedArrival, request: { ...request, amountRequestedKobo: confirmed >= captured && captured > 0n ? null : request.amountRequestedKobo } };
  if (request?.status === "pending") return { status: confirmed >= captured && captured > 0n ? "confirming" : confirmed > 0n ? "partially_refunded" : "pending", amountConfirmedKobo, estimatedArrival, request: { ...request, amountRequestedKobo: confirmed >= captured && captured > 0n ? null : request.amountRequestedKobo } };
  if (requestStatus === "succeeded" && confirmed === 0n) return { status: "confirming", amountConfirmedKobo, estimatedArrival: null, request: null };
  const status = confirmed === 0n ? (request?.status === "not_completed" ? "not_completed" : "not_refunded")
    : confirmed >= captured && captured > 0n ? "refunded" : "partially_refunded";
  return { status, amountConfirmedKobo, estimatedArrival, request };
}

function customerPaymentStatus(value: unknown): string {
  switch (value) {
    case "created": case "pending": return "pending";
    case "succeeded": case "paid": return "paid";
    case "failed": case "cancelled": case "disputed": case "underpaid": case "on_hold": return value;
    default: return "pending";
  }
}

export function customerDeliveryEstimate(country: unknown, state: unknown, paymentStatus: string): string | null {
  if (paymentStatus !== "paid") return null;
  if (typeof country === "string" && country.toUpperCase() === "NG" && typeof state === "string") {
    const subdivision = normalizeSubdivision("NG", state);
    if (subdivision?.code === "NG-LA") return "Lagos: 4–5 working days";
    if (subdivision) return "elsewhere in Nigeria: 5–7 working days";
  }
  if (typeof country === "string" && country.toUpperCase() !== "NG" && country.length === 2 && isAssignedCountryCode(country)) return "international: 7–10 working days";
  return "Delivery timing will be confirmed by support.";
}

export type CustomerOrderCursorPayload = { v: 1; identityId: string; createdAt: string; orderId: string };
function cursorKey(env: Environment): Buffer { return secretKey(env, "CUSTOMER_ORDER_CURSOR_HMAC_KEY"); }
export function signCustomerOrderCursor(payload: CustomerOrderCursorPayload, env: Environment): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", cursorKey(env)).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}
export function readCustomerOrderCursor(value: string | undefined, identityId: string, env: Environment): CustomerOrderCursorPayload | undefined {
  if (!value) return undefined;
  if (value.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) throw new CustomerAuthSessionError();
  const [encoded, signature, extra] = value.split(".");
  if (!encoded || !signature || extra !== undefined) throw new CustomerAuthSessionError();
  const expected = createHmac("sha256", cursorKey(env)).update(encoded).digest("hex");
  let supplied: string;
  try {
    const decoded = Buffer.from(signature, "base64url");
    if (decoded.length !== 32 || decoded.toString("base64url") !== signature) throw new Error("invalid cursor signature");
    supplied = decoded.toString("hex");
  } catch { throw new CustomerAuthSessionError(); }
  if (!safeEqualHex(expected, supplied)) throw new CustomerAuthSessionError();
  let payload: unknown;
  try {
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) throw new Error("invalid cursor encoding");
    payload = JSON.parse(decoded.toString("utf8"));
  } catch { throw new CustomerAuthSessionError(); }
  if (typeof payload !== "object" || payload === null) throw new CustomerAuthSessionError();
  const candidate = payload as Record<string, unknown>;
  const createdAt = typeof candidate.createdAt === "string" ? candidate.createdAt : "";
  const timestamp = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)\.(\d{6})Z$/.exec(createdAt);
  const validTimestamp = !!timestamp && Number(timestamp[1]) >= 1 && Number(timestamp[2]) >= 1 && Number(timestamp[2]) <= 12
    && Number(timestamp[3]) >= 1 && Number(timestamp[3]) <= new Date(Date.UTC(Number(timestamp[1]), Number(timestamp[2]), 0)).getUTCDate()
    && Number(timestamp[4]) <= 23 && Number(timestamp[5]) <= 59 && Number(timestamp[6]) <= 59;
  if (candidate.v !== 1 || candidate.identityId !== identityId || !validTimestamp || typeof candidate.orderId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate.orderId)) throw new CustomerAuthSessionError();
  if (Buffer.from(JSON.stringify(candidate)).toString("base64url") !== encoded) throw new CustomerAuthSessionError();
  return candidate as CustomerOrderCursorPayload;
}

function header(request: CustomerAuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

export function canonicalCustomerEmail(value: string): string {
  const normalized = value.trim().normalize("NFKC");
  const separator = normalized.lastIndexOf("@");
  if (separator <= 0 || separator === normalized.length - 1) return normalized;
  return `${normalized.slice(0, separator)}@${normalized.slice(separator + 1).toLowerCase()}`;
}

function emailRateLimitSubject(email: string): string {
  return email.toLowerCase();
}

function apiOriginMatches(request: CustomerAuthRequest, env: Environment): boolean {
  const origin = header(request, "origin");
  return !!origin && origin === env.AURAY_STOREFRONT_ORIGIN;
}

function keyring(env: Environment, prefix: string) {
  const parsed = parseCustomerKeyring(env[`${prefix}_KEYS`], env[`${prefix}_ACTIVE_KEY_ID`]);
  if (!parsed) throw new ServiceUnavailableException();
  return parsed;
}

function secretKey(env: Environment, name: string): Buffer {
  const value = env[name];
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new ServiceUnavailableException();
  const decoded = Buffer.from(value, "base64url");
  if (decoded.length !== 32 || decoded.toString("base64url") !== value) throw new ServiceUnavailableException();
  return decoded;
}

function validToken(value: string | undefined): value is string {
  return !!value && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** Minimal adapter lets commerce authorize a customer on its existing transaction connection. */
export interface CustomerSessionQueryAdapter {
  query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

export interface LockedCustomerSession { sessionId: string; identityId: string; email: string; }

export async function lockAndRefreshCustomerSession(
  client: CustomerSessionQueryAdapter,
  token: string | undefined,
  csrf?: string,
): Promise<LockedCustomerSession | undefined> {
  if (!validToken(token) || (csrf !== undefined && !validToken(csrf))) return undefined;
  const locked = await client.query<{ session_id: string; identity_id: string; email: string; csrf_token_hash: string; idle_expires_at: Date; absolute_expires_at: Date; normalizer_version: number }>(
    `select s.id as session_id,s.identity_id,i.canonical_email as email,s.csrf_token_hash,
            s.idle_expires_at,s.absolute_expires_at,i.normalizer_version
       from customer_sessions s join customer_identities i on i.id=s.identity_id
      where s.token_hash=$1 and s.revoked_at is null and i.disabled_at is null
      for update of s for share of i`, [hashSecret(token)]);
  const row = locked.rows[0];
  if (!row || row.normalizer_version !== 1 || (csrf !== undefined && row.csrf_token_hash !== hashSecret(csrf))) return undefined;
  const nowResult = await client.query<{ now: Date }>("select clock_timestamp() as now");
  const now = nowResult.rows[0]?.now;
  if (!now || row.idle_expires_at <= now || row.absolute_expires_at <= now) return undefined;
  const refreshed = await client.query<{ id: string }>(
    `update customer_sessions set last_seen_at=$2,
       idle_expires_at=least($2::timestamptz+interval '30 minutes',absolute_expires_at),
       metadata_delete_after=least($2::timestamptz+interval '30 minutes',absolute_expires_at)+interval '30 days'
     where id=$1 and revoked_at is null returning id`, [row.session_id, now]);
  return refreshed.rows.length ? { sessionId: row.session_id, identityId: row.identity_id, email: row.email } : undefined;
}

async function customerSessionRemainsLive(client: CustomerSessionQueryAdapter, sessionId: string): Promise<boolean> {
  const result = await client.query<{ live: boolean }>(
    `select exists(
       select 1 from customer_sessions s join customer_identities i on i.id=s.identity_id
        where s.id=$1 and s.revoked_at is null and i.disabled_at is null and i.normalizer_version=1
          and s.idle_expires_at>clock_timestamp() and s.absolute_expires_at>clock_timestamp()
     ) as live`, [sessionId]);
  return result.rows[0]?.live === true;
}

function clientIp(request: CustomerAuthRequest, env: Environment): string {
  const address = header(request, "x-auray-client-ip");
  const signature = header(request, "x-auray-client-ip-signature");
  if (!address || isIP(address) === 0 || !signature || !verifyClientIpSignature(secretKey(env, "CUSTOMER_CLIENT_IP_HMAC_KEY"), address, signature)) throw new ServiceUnavailableException();
  return address;
}

@Injectable()
export class CustomerAuthService {
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool | undefined,
    @Inject(CUSTOMER_AUTH_ENV) private readonly env: Environment = process.env,
  ) {}

  private db(): Pool {
    if (!this.pool) throw new ServiceUnavailableException();
    return this.pool;
  }

  private async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db().connect();
    try {
      await client.query("begin");
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  private subjectHashes(scope: string, subject: string): Array<{ keyId: string; hash: string }> {
    const ring = keyring(this.env, "CUSTOMER_RATE_LIMIT_HMAC");
    return [...ring.keys.entries()].map(([keyId, key]) => ({
      keyId,
      hash: createHmac("sha256", key).update(`auray-customer-rate-v1\0${scope}\0${subject}`, "utf8").digest("hex"),
    }));
  }

  private async lockSubjects(client: PoolClient, subjects: Array<{ scope: string; subject: string }>): Promise<void> {
    const stable = [...new Set(subjects.map((value) => JSON.stringify([value.scope, value.subject])))].sort();
    for (const identity of stable) await client.query("select pg_advisory_xact_lock(hashtextextended($1, 614229))", [identity]);
  }

  private async consumeLimit(client: PoolClient, scope: string, subject: string, seconds: number, maximum: number): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    await this.incrementLimit(client, scope, subject);
    const count = await this.countLimit(client, scope, subject, seconds);
    return { allowed: count <= maximum, retryAfterSeconds: count >= maximum ? await this.retryAfterSeconds(client, scope, subject, seconds, maximum) : 0 };
  }

  private async incrementLimit(client: PoolClient, scope: string, subject: string): Promise<void> {
    const hashes = this.subjectHashes(scope, subject);
    for (const entry of hashes) {
      await client.query(
        `insert into customer_auth_rate_limits(scope, subject_key_hash, window_started_at, request_count)
         values ($1, $2, date_trunc('minute',statement_timestamp()), 1) on conflict (scope, subject_key_hash, window_started_at)
         do update set request_count=customer_auth_rate_limits.request_count+1`,
        [scope, entry.hash],
      );
    }
  }

  private async countLimit(client: PoolClient, scope: string, subject: string, seconds: number): Promise<number> {
    const hashes = this.subjectHashes(scope, subject);
    const counts = await client.query<{ count: string }>(
      `select coalesce(max(total),0)::text as count from (
         select subject_key_hash, sum(request_count) as total
           from customer_auth_rate_limits
          where scope=$1 and subject_key_hash=any($2::varchar[])
            and window_started_at >= date_trunc('minute',statement_timestamp()-($3::double precision * interval '1 second'))
          group by subject_key_hash
       ) counters`,
      [scope, hashes.map((entry) => entry.hash), seconds],
    );
    return Number(counts.rows[0]?.count ?? 0);
  }

  private async retryAfterSeconds(client: PoolClient, scope: string, subject: string, seconds: number, maximum: number): Promise<number> {
    const hashes = this.subjectHashes(scope, subject).map((entry) => entry.hash);
    const buckets = await client.query<{ subjectKeyHash: string; windowStartedAt: Date; requestCount: number; databaseNow: Date }>(
      `select subject_key_hash as "subjectKeyHash",window_started_at as "windowStartedAt",request_count as "requestCount",statement_timestamp() as "databaseNow"
         from customer_auth_rate_limits where scope=$1 and subject_key_hash=any($2::varchar[])
          and window_started_at >= date_trunc('minute',statement_timestamp()-($3::double precision * interval '1 second'))
        order by subject_key_hash,window_started_at`, [scope, hashes, seconds]);
    const byHash = new Map<string, Array<{ startedAt: Date; count: number }>>();
    for (const bucket of buckets.rows) {
      const values = byHash.get(bucket.subjectKeyHash) ?? [];
      values.push({ startedAt: bucket.windowStartedAt, count: bucket.requestCount });
      byHash.set(bucket.subjectKeyHash, values);
    }
    const now = buckets.rows[0]?.databaseNow.getTime() ?? Date.now();
    let retryAt = now;
    for (const values of byHash.values()) {
      let remaining = values.reduce((total, bucket) => total + bucket.count, 0);
      if (remaining < maximum) continue;
      for (const bucket of values) {
        remaining -= bucket.count;
        if (remaining < maximum) {
          retryAt = Math.max(retryAt, bucket.startedAt.getTime() + (seconds + 60) * 1_000);
          break;
        }
      }
    }
    return Math.max(1, Math.ceil((retryAt - now) / 1_000));
  }

  private async limitResult(client: PoolClient, email: string | null, ip: string, mode: "challenge" | "verify"): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    await this.lockSubjects(client, [
      { scope: "ip", subject: ip },
      ...(email ? [{ scope: "email", subject: emailRateLimitSubject(email) }] : []),
    ]);
    const checks: Array<[string, string, number, number]> = mode === "challenge"
      ? [["challenge_ip_15m", ip, 15 * 60, 20], ...(email ? [["challenge_email_15m", emailRateLimitSubject(email), 15 * 60, 3] as [string, string, number, number], ["challenge_email_1d", emailRateLimitSubject(email), 24 * 60 * 60, 10] as [string, string, number, number]] : [])]
      : [["verify_ip_15m", ip, 15 * 60, 20], ...(email ? [["verify_email_15m", emailRateLimitSubject(email), 15 * 60, 10] as [string, string, number, number]] : [])];
    const results = [];
    for (const [scope, subject, windowSeconds, maximum] of checks) results.push(await this.consumeLimit(client, scope, subject, windowSeconds, maximum));
    return { allowed: results.every((result) => result.allowed), retryAfterSeconds: Math.max(0, ...results.map((result) => result.retryAfterSeconds)) };
  }

  private async requireEnabled(request: CustomerAuthRequest, checkOrigin = true): Promise<{ ip: string }> {
    if (this.env.CUSTOMER_AUTH_ENABLED !== "true" || checkOrigin && !apiOriginMatches(request, this.env)) throw new ServiceUnavailableException();
    return { ip: clientIp(request, this.env) };
  }

  async requestCode(emailInput: string, flowToken: string, request: CustomerAuthRequest): Promise<{ accepted: true; challengeId: string; retryAfterSeconds: number }> {
    const { ip } = await this.requireEnabled(request);
    if (!validToken(flowToken)) throw new ServiceUnavailableException();
    const email = canonicalCustomerEmail(emailInput);
    const flowHash = hashSecret(flowToken);
    const otpRing = keyring(this.env, "CUSTOMER_OTP_HMAC");
    const deliveryRing = keyring(this.env, "CUSTOMER_DELIVERY_ENCRYPTION");
    const activeMacKey = otpRing.keys.get(otpRing.activeKeyId)!;
    const activeDeliveryKey = deliveryRing.keys.get(deliveryRing.activeKeyId)!;
    const allowed = await this.transaction(async (client) => {
      await this.lockSubjects(client, [{ scope: "email", subject: emailRateLimitSubject(email) }, { scope: "ip", subject: ip }]);
      const limitsOk = await this.limitResult(client, email, ip, "challenge");
      const current = await client.query<{ id: string; resend_blocked: boolean; attempt_count: number; retry_after_seconds: number }>(
        `select id, resend_after > clock_timestamp() as resend_blocked, attempt_count,
                greatest(1,ceil(extract(epoch from (expires_at-clock_timestamp())))::int) as retry_after_seconds
           from customer_auth_challenges
          where canonical_email=$1 and flow_id_hash=$2 and consumed_at is null and superseded_at is null and expires_at > clock_timestamp()
          order by created_at desc limit 1 for update`, [email, flowHash]);
      const previous = current.rows[0];
      if (!limitsOk.allowed) return { accepted: false as const, challengeId: previous?.id, retryAfterSeconds: limitsOk.retryAfterSeconds };
      if (previous && previous.attempt_count >= 5) return { accepted: false as const, challengeId: undefined, retryAfterSeconds: previous.retry_after_seconds };
      if (previous?.resend_blocked) return { accepted: true as const, challengeId: previous.id };
      const activeCount = await client.query<{ count: string; retry_after_seconds: number | null }>(
        `select count(*)::text as count,
                greatest(1,ceil(extract(epoch from (min(expires_at)-clock_timestamp())))::int) as retry_after_seconds
           from customer_auth_challenges
          where canonical_email=$1 and consumed_at is null and superseded_at is null and expires_at > clock_timestamp()`, [email]);
      if (Number(activeCount.rows[0]?.count ?? 0) >= MAX_ACTIVE_CHALLENGES && !previous) {
        return { accepted: false as const, challengeId: undefined, retryAfterSeconds: activeCount.rows[0]?.retry_after_seconds ?? RESEND_SECONDS };
      }

      if (previous) {
        await client.query("update customer_auth_challenges set superseded_at=clock_timestamp(), delivery_ciphertext=null, delivery_key_id=null, metadata_delete_after=clock_timestamp()+interval '30 days' where id=$1", [previous.id]);
        await client.query("update email_outbox set status='cancelled', claimed_until=null, updated_at=clock_timestamp() where id=(select delivery_outbox_id from customer_auth_challenges where id=$1) and status in ('pending','processing')", [previous.id]);
      }

      const challengeId = randomUUID();
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const inheritedAttempts = previous?.attempt_count ?? 0;
      await client.query(
        `insert into customer_auth_challenges(id,canonical_email,flow_id_hash,purpose,code_mac,mac_key_id,delivery_ciphertext,delivery_key_id,attempt_count,expires_at,resend_after,metadata_delete_after)
         values($1,$2,$3,'customer_sign_in',$4,$5,$6,$7,$8,clock_timestamp()+interval '5 minutes',clock_timestamp()+interval '60 seconds',clock_timestamp()+interval '30 days 5 minutes')`,
        [challengeId, email, flowHash, createOtpMac(activeMacKey, challengeId, flowHash, email, code), otpRing.activeKeyId,
          encryptDeliveryMaterial(activeDeliveryKey, challengeId, flowHash, email, code), deliveryRing.activeKeyId, inheritedAttempts]);
      const outboxId = randomUUID();
      await client.query(
        `insert into email_outbox(id,idempotency_key,event_type,recipient,payload,status,attempt_count,available_at,delivery_status,created_at,updated_at)
         values($1,$2,'customer.auth.otp',$3,$4,'pending',0,clock_timestamp(),'queued',clock_timestamp(),clock_timestamp())`,
        [outboxId, `customer-auth:${challengeId}`, email, JSON.stringify({ challengeId })]);
      await client.query("update customer_auth_challenges set delivery_outbox_id=$2 where id=$1", [challengeId, outboxId]);
      return { accepted: true as const, challengeId };
    });
    if (!allowed.accepted || !allowed.challengeId) throw new CustomerAuthRateLimitError(allowed.retryAfterSeconds);
    return { accepted: true, challengeId: allowed.challengeId, retryAfterSeconds: RESEND_SECONDS };
  }

  async verifyCode(challengeId: string, code: string, flowToken: string, request: CustomerAuthRequest): Promise<CustomerAuthSessionResult | undefined> {
    const { ip } = await this.requireEnabled(request);
    const flowHash = validToken(flowToken) ? hashSecret(flowToken) : hashSecret("invalid-flow");
    if (!CUSTOMER_CHALLENGE_ID_PATTERN.test(challengeId) || !validToken(flowToken)) {
      const ipAllowed = await this.transaction((client) => this.limitResult(client, null, ip, "verify"));
      if (!ipAllowed.allowed) throw new CustomerAuthRateLimitError(ipAllowed.retryAfterSeconds);
      return undefined;
    }
    const macRing = keyring(this.env, "CUSTOMER_OTP_HMAC");
    const token = randomToken();
    const csrf = randomToken();
    const result = await this.transaction(async (client) => {
      const lookup = await client.query<{ canonical_email: string }>(
        "select canonical_email from customer_auth_challenges where id=$1 and flow_id_hash=$2",
        [challengeId, flowHash],
      );
      const emailForLock = lookup.rows[0]?.canonical_email;
      await this.lockSubjects(client, [{ scope: "ip", subject: ip }, ...(emailForLock ? [{ scope: "email", subject: emailRateLimitSubject(emailForLock) }] : [])]);
      const ipLimit = await this.consumeLimit(client, "verify_ip_15m", ip, 15 * 60, 20);
      const emailLimit = emailForLock
        ? await this.consumeLimit(client, "verify_email_15m", emailRateLimitSubject(emailForLock), 15 * 60, 10)
        : { allowed: true, retryAfterSeconds: 0 };
      const challengeResult = await client.query<{ id: string; canonical_email: string; flow_id_hash: string; code_mac: string; mac_key_id: string; attempt_count: number }>(
        `select id,canonical_email,flow_id_hash,code_mac,mac_key_id,attempt_count from customer_auth_challenges
          where id=$1 and flow_id_hash=$2 and consumed_at is null and superseded_at is null and expires_at > clock_timestamp()
          for update`, [challengeId, flowHash]);
      const challenge = challengeResult.rows[0];
      if (!challenge) return { session: undefined, rateLimited: !ipLimit.allowed, retryAfterSeconds: ipLimit.retryAfterSeconds };
      if (!ipLimit.allowed || !emailLimit.allowed) return { session: undefined, rateLimited: true, retryAfterSeconds: Math.max(ipLimit.retryAfterSeconds, emailLimit.retryAfterSeconds) };
      if (challenge.attempt_count >= 5) return { session: undefined, rateLimited: false };
      const macKey = macRing.keys.get(challenge.mac_key_id);
      const matches = !!macKey && safeEqualHex(challenge.code_mac, createOtpMac(macKey, challenge.id, flowHash, challenge.canonical_email, code));
      if (!matches) {
        await client.query("update customer_auth_challenges set attempt_count=least(attempt_count+1,5) where id=$1", [challenge.id]);
        return { session: undefined, rateLimited: false };
      }
      const consumed = await client.query("update customer_auth_challenges set consumed_at=clock_timestamp(),delivery_ciphertext=null,delivery_key_id=null,metadata_delete_after=clock_timestamp()+interval '30 days' where id=$1 and consumed_at is null and superseded_at is null and expires_at > clock_timestamp() returning id", [challenge.id]);
      if (!consumed.rowCount) return { session: undefined, rateLimited: false };
      const identity = await client.query<{ id: string }>(
        `insert into customer_identities(canonical_email,normalizer_version,verified_at)
         values($1,1,clock_timestamp()) on conflict(canonical_email) do update set verified_at=customer_identities.verified_at
          where customer_identities.disabled_at is null returning id`, [challenge.canonical_email]);
      const identityId = identity.rows[0]?.id;
      if (!identityId) return { session: undefined, rateLimited: false };
      const session = await client.query<{ expires_at: Date }>(
        `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,last_seen_at,idle_expires_at,absolute_expires_at,metadata_delete_after)
         values($1,$2,$3,clock_timestamp(),clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '24 hours',clock_timestamp()+interval '30 days 30 minutes')
         returning absolute_expires_at as expires_at`, [identityId, hashSecret(token), hashSecret(csrf)]);
      return { session: { sessionBearer: token, csrfToken: csrf, expiresAt: new Date(session.rows[0]!.expires_at).toISOString() }, rateLimited: false };
    });
    if (result && "rateLimited" in result && result.rateLimited) throw new CustomerAuthRateLimitError(result.retryAfterSeconds);
    return result && "session" in result ? result.session : undefined;
  }

  async currentSession(token: string | undefined, request: CustomerAuthRequest): Promise<{ authenticated: true; email: string; expiresAt: string }> {
    await this.requireEnabled(request, false);
    if (!validToken(token)) throw new CustomerAuthSessionError();
    const session = await this.transaction(async (client) => {
      const authorized = await lockAndRefreshCustomerSession(client, token);
      if (!authorized) return undefined;
      const result = await client.query<{ absolute_expires_at: Date }>("select absolute_expires_at from customer_sessions where id=$1", [authorized.sessionId]);
      return result.rows[0] ? { email: authorized.email, absoluteExpiresAt: result.rows[0].absolute_expires_at } : undefined;
    });
    if (!session) throw new CustomerAuthSessionError();
    return { authenticated: true, email: session.email, expiresAt: new Date(session.absoluteExpiresAt).toISOString() };
  }

  /** Creates a verified-checkout grant only inside the caller's order-creation transaction. */
  async grantVerifiedCheckout(
    client: CustomerSessionQueryAdapter,
    token: string | undefined,
    orderId: string,
    checkoutEmail: string,
    transport: CustomerAuthRequest,
  ): Promise<boolean> {
    if (this.env.CUSTOMER_AUTH_ENABLED !== "true" || this.env.CUSTOMER_ORDER_ACCESS_ENABLED !== "true" || !validToken(token)) return false;
    const keyId = header(transport, "x-customer-bff-key-id");
    const supplied = header(transport, "x-customer-bff-key");
    const key = keyId ? parseCustomerBffKeyring(this.env.CUSTOMER_AUTH_BFF_KEYS).get(keyId) : undefined;
    const decoded = supplied && /^[A-Za-z0-9_-]{43}$/.test(supplied) ? Buffer.from(supplied, "base64url") : undefined;
    if (!key || !decoded || decoded.length !== 32 || decoded.toString("base64url") !== supplied || !safeEqualHex(key.toString("hex"), decoded.toString("hex"))) return false;
    const session = await lockAndRefreshCustomerSession(client, token);
    if (!session || session.email !== canonicalCustomerEmail(checkoutEmail)) return false;
    const identity = await client.query<{ normalizer_version: number; disabled_at: Date | null }>(
      "select normalizer_version,disabled_at from customer_identities where id=$1",
      [session.identityId],
    );
    // Checkout authorization linearizes at this live-session check immediately before grant persistence.
    if (identity.rows[0]?.normalizer_version !== 1 || identity.rows[0].disabled_at || !await customerSessionRemainsLive(client, session.sessionId)) return false;
    const granted = await client.query<{ id: string }>(
      `insert into customer_order_access(identity_id,order_id,grant_source)
       values($1,$2,'verified_checkout') on conflict do nothing returning id`,
      [session.identityId, orderId],
    );
    if (granted.rows[0]) await client.query(
      `insert into audit_events(action,entity_type,entity_id,details)
       values('customer_order_access.granted','customer_order_access',$1,jsonb_build_object('grantSource','verified_checkout'))`,
      [granted.rows[0].id],
    );
    return true;
  }

  async claimOrder(reference: string, token: string | undefined, csrf: string | undefined, guestToken: string | undefined, request: CustomerAuthRequest): Promise<void> {
    if (this.env.CUSTOMER_ORDER_ACCESS_ENABLED !== "true") throw new ServiceUnavailableException();
    const { ip } = await this.requireEnabled(request);
    if (!CUSTOMER_ORDER_REFERENCE_PATTERN.test(reference) || !validToken(token) || !validToken(csrf) || !guestToken || guestToken.length > 512) throw new CustomerAuthSessionError();
    const denied = await this.transaction(async (client) => {
      await this.lockSubjects(client, [{ scope: "ip", subject: ip }]);
      const claimLimit = await this.consumeLimit(client, "claim_ip_15m", ip, 15 * 60, 10);
      if (!claimLimit.allowed) return { denied: false, retryAfterSeconds: claimLimit.retryAfterSeconds };
      const session = await lockAndRefreshCustomerSession(client, token, csrf);
      if (!session) return { denied: true, retryAfterSeconds: 0 };
      const order = await client.query<{ id: string; customer_email: string }>(
        `select id,customer_email from orders where order_reference=$1 for update`, [reference]);
      const target = order.rows[0];
      if (!target || canonicalCustomerEmail(target.customer_email) !== session.email) return { denied: true, retryAfterSeconds: 0 };
      const proof = await client.query<{ id: string }>(
        `select id from guest_order_tokens where order_id=$1 and token_hash=$2 and revoked_at is null and expires_at>clock_timestamp() for update`,
        [target.id, hashSecret(guestToken)]);
      if (!proof.rows[0]) return { denied: true, retryAfterSeconds: 0 };
      if (!await customerSessionRemainsLive(client, session.sessionId)) return { denied: true, retryAfterSeconds: 0 };
      const existing = await client.query<{ identity_id: string }>(
        `select identity_id from customer_order_access where order_id=$1 and revoked_at is null for update`, [target.id]);
      const stillValid = await client.query<{ valid: boolean }>(
        `select exists(select 1 from guest_order_tokens where id=$1 and order_id=$2 and token_hash=$3
          and revoked_at is null and expires_at>clock_timestamp()) as valid`,
        [proof.rows[0].id, target.id, hashSecret(guestToken)]);
      if (!stillValid.rows[0]?.valid || !await customerSessionRemainsLive(client, session.sessionId)) return { denied: true, retryAfterSeconds: 0 };
      if (existing.rows[0]) return { denied: existing.rows[0].identity_id !== session.identityId, retryAfterSeconds: 0 };
      const inserted = await client.query<{ id: string }>(
        `insert into customer_order_access(identity_id,order_id,grant_source,source_guest_token_id)
         values($1,$2,'guest_claim',$3) on conflict do nothing returning id`, [session.identityId, target.id, proof.rows[0].id]);
      if (inserted.rows[0]) await client.query(
        `insert into audit_events(action,entity_type,entity_id,details)
         values('customer_order_access.granted','customer_order_access',$1,jsonb_build_object('grantSource','guest_claim'))`,
        [inserted.rows[0].id],
      );
      return { denied: inserted.rows.length !== 1, retryAfterSeconds: 0 };
    });
    if (denied.retryAfterSeconds > 0) throw new CustomerAuthRateLimitError(denied.retryAfterSeconds);
    if (denied.denied) throw new CustomerAuthSessionError();
  }

  async listCustomerOrders(token: string | undefined, cursorValue: string | undefined, limitValue: string | undefined, request: CustomerAuthRequest) {
    if (this.env.CUSTOMER_ORDER_ACCESS_ENABLED !== "true") throw new ServiceUnavailableException();
    await this.requireEnabled(request, false);
    if (!validToken(token)) throw new CustomerAuthSessionError();
    const limit = limitValue === undefined ? 20 : /^\d{1,2}$/.test(limitValue) ? Number(limitValue) : NaN;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new CustomerAuthSessionError();
    return this.transaction(async (client) => {
      const session = await lockAndRefreshCustomerSession(client, token);
      if (!session) throw new CustomerAuthSessionError();
      const cursor = readCustomerOrderCursor(cursorValue, session.identityId, this.env);
      const grants = await client.query<{ id: string; order_id: string }>(
        `select a.id,o.id as order_id
           from customer_order_access a join orders o on o.id=a.order_id
          where a.identity_id=$1 and a.revoked_at is null ${cursor ? "and (o.created_at,o.id)<($2::timestamptz,$3::uuid)" : ""}
          order by o.created_at desc,o.id desc limit ${limit + 1} for share of a`,
        cursor ? [session.identityId,cursor.createdAt,cursor.orderId] : [session.identityId]);
      const authorizedGrantIds = grants.rows.map((grant) => grant.id);
      const hasMore = authorizedGrantIds.length > limit;
      const selectedGrants = grants.rows.slice(0,limit);
      const rows = selectedGrants.length
        ? await client.query<Record<string, unknown>>(
          `select o.id,o.order_reference as reference,
             to_char(o.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAt",
             o.order_status as "orderStatus",o.fulfilment_status as "fulfilmentStatus",
             count(oi.id)::int as "itemCount",o.product_total_kobo::text as "productTotalKobo",
              payment_state.status as "paymentStatus",o.delivery_address->>'country' as country,o.delivery_address->>'state' as state,
              coalesce(financial.confirmed_refund_kobo,'0') as "confirmedRefundKobo",
              financial.captured_kobo as "capturedKobo",
              latest_refund.status as "refundRequestStatus",latest_refund.amount_kobo as "refundRequestedKobo",
              card_payment.is_card as "isNgNCard",
             coalesce((select jsonb_agg(jsonb_build_object('name',snapshot.product_name_snapshot,'quantity',snapshot.quantity) order by snapshot.id)
                 from (select oi2.id,oi2.product_name_snapshot,oi2.quantity from order_items oi2 where oi2.order_id=o.id order by oi2.id limit 3) snapshot),'[]'::jsonb) as "productSummary"
           from customer_order_access a join orders o on o.id=a.order_id left join order_items oi on oi.order_id=o.id
           left join lateral (${customerOrderPaymentStateSql}) payment_state on true
           left join lateral (
             select coalesce(sum(fact."refundedAmountKobo"::numeric) filter(where fact."factType"='confirmed_refund'),0)::text as confirmed_refund_kobo,
                    coalesce(sum(fact."capturedPrincipalKobo"::numeric) filter(where fact."factType"='capture'),0)::text as captured_kobo
               from (${financialFactsSql}) fact where fact."orderId"=o.id
           ) financial on true
           left join lateral (
             select rr.status,rr.amount_kobo::text as amount_kobo from payment_attempts pa join refund_requests rr on rr.payment_attempt_id=pa.id
              where pa.order_id=o.id order by rr.requested_at desc,rr.id desc limit 1
           ) latest_refund on true
           left join lateral (
             select exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.provider='bachs'
               and pa.provider_currency='NGN' and pa.provider_payment_method in ('NGN_CARD','card')) as is_card
           ) card_payment on true
          where a.id=any($1::uuid[]) and a.identity_id=$2 and a.revoked_at is null
          group by a.id,o.id,payment_state.status,financial.confirmed_refund_kobo,financial.captured_kobo,latest_refund.status,latest_refund.amount_kobo,card_payment.is_card order by o.created_at desc,o.id desc`,
          [selectedGrants.map((grant) => grant.id),session.identityId])
        : { rows: [] as Record<string, unknown>[] };
      if (!await customerSessionRemainsLive(client, session.sessionId)) throw new CustomerAuthSessionError();
      const selected = rows.rows;
      const items = selected.map((row) => ({
        reference: row.reference, createdAt: row.createdAt, orderStatus: row.orderStatus,
        fulfilmentStatus: row.fulfilmentStatus, itemCount: row.itemCount,
        productTotal: { amountKobo: row.productTotalKobo, currency: "NGN" },
        originalPayment: /^[1-9]\d*$/.test(String(row.capturedKobo ?? "0")) ? { amountKobo: String(row.capturedKobo), currency: "NGN" } : null,
        productPayment: { status: customerPaymentStatus(row.paymentStatus) },
        refund: customerRefundProjection(row.isNgNCard === true, String(row.capturedKobo ?? "0"), String(row.confirmedRefundKobo ?? "0"), row.refundRequestStatus, row.refundRequestedKobo),
        productSummary: row.productSummary,
        deliveryEstimate: customerDeliveryEstimate(row.country, row.state, customerPaymentStatus(row.paymentStatus)),
      }));
      const last = selected.at(-1);
      return { items, nextCursor: hasMore && last ? signCustomerOrderCursor({ v: 1, identityId: session.identityId, createdAt: String(last.createdAt), orderId: String(last.id) }, this.env) : null };
    });
  }

  async getCustomerOrder(reference: string, token: string | undefined, request: CustomerAuthRequest) {
    if (this.env.CUSTOMER_ORDER_ACCESS_ENABLED !== "true") throw new ServiceUnavailableException();
    await this.requireEnabled(request, false);
    if (!validToken(token) || !CUSTOMER_ORDER_REFERENCE_PATTERN.test(reference)) throw new CustomerAuthSessionError();
    return this.transaction(async (client) => {
      const session = await lockAndRefreshCustomerSession(client, token);
      if (!session) throw new CustomerAuthSessionError();
      const grant = await client.query<{ id: string }>(
        `select a.id from customer_order_access a join orders o on o.id=a.order_id
          where a.identity_id=$1 and a.revoked_at is null and o.order_reference=$2
          for share of a`, [session.identityId,reference]);
      if (!grant.rows[0]) throw new CustomerAuthSessionError();
      const result = await client.query<Record<string, unknown>>(
        `select o.id,o.order_reference as reference,
           to_char(o.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAt",
           o.order_status as "orderStatus",o.fulfilment_status as "fulfilmentStatus",
           o.product_total_kobo::text as "productTotalKobo",o.delivery_address->>'country' as country,o.delivery_address->>'state' as state,
            payment_state.status as "paymentStatus",
            coalesce(financial.confirmed_refund_kobo,'0') as "confirmedRefundKobo",
            financial.captured_kobo as "capturedKobo",
            latest_refund.status as "refundRequestStatus",latest_refund.amount_kobo as "refundRequestedKobo",
            card_payment.is_card as "isNgNCard",
           coalesce((select jsonb_agg(jsonb_build_object('name',oi.product_name_snapshot,'sku',oi.sku_snapshot,'size',oi.size_snapshot,'color',oi.color_snapshot,'quantity',oi.quantity,'unitPriceKobo',oi.unit_price_kobo::text,'lineTotalKobo',oi.line_total_kobo::text) order by oi.id) from order_items oi where oi.order_id=o.id),'[]'::jsonb) as items
         from customer_order_access a join orders o on o.id=a.order_id
         left join lateral (${customerOrderPaymentStateSql}) payment_state on true
         left join lateral (
           select coalesce(sum(fact."refundedAmountKobo"::numeric) filter(where fact."factType"='confirmed_refund'),0)::text as confirmed_refund_kobo,
                  coalesce(sum(fact."capturedPrincipalKobo"::numeric) filter(where fact."factType"='capture'),0)::text as captured_kobo
             from (${financialFactsSql}) fact where fact."orderId"=o.id
         ) financial on true
         left join lateral (
           select rr.status,rr.amount_kobo::text as amount_kobo from payment_attempts pa join refund_requests rr on rr.payment_attempt_id=pa.id
            where pa.order_id=o.id order by rr.requested_at desc,rr.id desc limit 1
         ) latest_refund on true
         left join lateral (
           select exists(select 1 from payment_attempts pa where pa.order_id=o.id and pa.provider='bachs'
             and pa.provider_currency='NGN' and pa.provider_payment_method in ('NGN_CARD','card')) as is_card
         ) card_payment on true
        where a.id=$1 and a.identity_id=$2 and a.revoked_at is null`, [grant.rows[0].id,session.identityId]);
      const row = result.rows[0];
      if (!row || !await customerSessionRemainsLive(client, session.sessionId)) throw new CustomerAuthSessionError();
      return { reference: row.reference, createdAt: row.createdAt, orderStatus: row.orderStatus, fulfilmentStatus: row.fulfilmentStatus,
        productTotal: { amountKobo: row.productTotalKobo, currency: "NGN" }, productPayment: { status: customerPaymentStatus(row.paymentStatus) },
        originalPayment: /^[1-9]\d*$/.test(String(row.capturedKobo ?? "0")) ? { amountKobo: String(row.capturedKobo), currency: "NGN" } : null,
        refund: customerRefundProjection(row.isNgNCard === true, String(row.capturedKobo ?? "0"), String(row.confirmedRefundKobo ?? "0"), row.refundRequestStatus, row.refundRequestedKobo),
        deliveryEstimate: customerDeliveryEstimate(row.country, row.state, customerPaymentStatus(row.paymentStatus)), items: row.items };
    });
  }

  async logout(token: string | undefined, csrf: string | undefined, request: CustomerAuthRequest): Promise<void> {
    await this.requireEnabled(request);
    if (!validToken(token) || !validToken(csrf)) throw new CustomerAuthSessionError();
    const result = await this.db().query(
      `update customer_sessions set revoked_at=clock_timestamp(),metadata_delete_after=clock_timestamp()+interval '30 days'
        where token_hash=$1 and csrf_token_hash=$2 and revoked_at is null and idle_expires_at > clock_timestamp() and absolute_expires_at > clock_timestamp()`, [hashSecret(token), hashSecret(csrf)]);
    if (!result.rowCount) throw new CustomerAuthSessionError();
  }

  async createOtpMessage(
    challengeId: string,
    outboxId: string,
    attempt: number,
    recipient: string,
    from: string,
    idempotencyKey: string,
  ): Promise<{ to: string; from: string; subject: string; html: string; idempotencyKey: string; maxAttempts: 1 } | undefined> {
    if (this.env.CUSTOMER_AUTH_ENABLED !== "true") return undefined;
    const result = await this.db().query<{ canonical_email: string; flow_id_hash: string; delivery_ciphertext: string; delivery_key_id: string; delivery_outbox_id: string }>(
      `select c.canonical_email,c.flow_id_hash,c.delivery_ciphertext,c.delivery_key_id,c.delivery_outbox_id
         from customer_auth_challenges c join email_outbox e on e.id=c.delivery_outbox_id
        where c.id=$1 and c.consumed_at is null and c.superseded_at is null
          and c.expires_at > clock_timestamp() and c.delivery_ciphertext is not null
          and e.id=$2 and e.status='processing' and e.attempt_count=$3 and e.claimed_until > clock_timestamp() and e.recipient=c.canonical_email
          and c.canonical_email=$4`, [challengeId, outboxId, attempt, recipient]);
    const row = result.rows[0];
    if (!row) return undefined;
    const ring = keyring(this.env, "CUSTOMER_DELIVERY_ENCRYPTION");
    const key = ring.keys.get(row.delivery_key_id);
    const code = key && decryptDeliveryMaterial(key, challengeId, row.flow_id_hash, row.canonical_email, row.delivery_ciphertext);
    if (!code || !from || !idempotencyKey) return undefined;
    const message = {
      to: row.canonical_email,
      from,
      subject: "Your Auray sign-in code",
      html: `<p>Use ${code} to sign in to your Auray order portal. It expires in five minutes. If you did not request it, ignore this email. Never share this code.</p>`,
      idempotencyKey,
      maxAttempts: 1 as const,
    };
    if (recipient !== message.to) return undefined;
    const stillClaimed = await this.db().query(
      `select 1 from customer_auth_challenges c join email_outbox e on e.id=c.delivery_outbox_id
        where c.id=$1 and c.consumed_at is null and c.superseded_at is null and c.expires_at > statement_timestamp()
          and c.delivery_ciphertext is not null and e.id=$2 and e.status='processing' and e.attempt_count=$3
          and e.claimed_until > statement_timestamp() and e.recipient=c.canonical_email and c.canonical_email=$4`,
      [challengeId, outboxId, attempt, recipient],
    );
    if (!stillClaimed.rowCount) return undefined;
    const reservation = await this.reserveOtpDeliveryCapacity(challengeId, outboxId, attempt, recipient);
    if (reservation === "stale") return undefined;
    if (reservation === "full") throw new ProviderError("SendByte", "retryable", true, "otp_capacity");
    if (reservation === "lease-short") throw new ProviderError("SendByte", "retryable", true, "otp_lease_short");
    return message;
  }

  async cleanupExpiredMetadata(): Promise<{ ciphertextsErased: number; deliveryEventsDeleted: number; outboxRowsDeleted: number; challengesDeleted: number; sessionsDeleted: number; identitiesDeleted: number; rateBucketsDeleted: number; retentionLagSeconds: number }> {
    const empty = { ciphertextsErased: 0, deliveryEventsDeleted: 0, outboxRowsDeleted: 0, challengesDeleted: 0, sessionsDeleted: 0, identitiesDeleted: 0, rateBucketsDeleted: 0, retentionLagSeconds: 0 };
    if (!this.pool) return empty;
    const pool = this.pool;
    const readiness = await pool.query<{ ready: boolean }>(`select
      to_regclass('public.customer_auth_challenges') is not null
      and to_regclass('public.customer_identities') is not null
      and to_regclass('public.customer_sessions') is not null
      and to_regclass('public.customer_auth_rate_limits') is not null as ready`);
    if (!readiness.rows[0]?.ready) return empty;
    const erased = await pool.query(`with victims as (
        select ctid from customer_auth_challenges
         where expires_at <= statement_timestamp() and delivery_ciphertext is not null
         order by expires_at, id limit 500
      )
      update customer_auth_challenges set delivery_ciphertext=null,delivery_key_id=null where ctid in(select ctid from victims)`);
    const events = await this.transaction(async (client) => {
      await client.query("select set_config('auray.customer_auth_retention','on',true)");
      return client.query(`delete from email_delivery_events where id in (
        select d.id from email_delivery_events d join email_outbox e on e.id=d.outbox_id
         where e.event_type='customer.auth.otp' and e.created_at <= statement_timestamp()-interval '30 days'
           and d.received_at <= statement_timestamp()-interval '30 days' limit 500)`);
    });
    const outbox = await pool.query(`delete from email_outbox where id in (
      select e.id from email_outbox e where e.event_type='customer.auth.otp' and e.created_at <= statement_timestamp()-interval '30 days'
        and not exists(select 1 from email_delivery_events d where d.outbox_id=e.id)
        and not exists(select 1 from email_delivery_events d where d.outbox_id=e.id and d.received_at > statement_timestamp()-interval '30 days')
        order by e.created_at limit 500)`);
    const challenges = await pool.query(`delete from customer_auth_challenges where id in (
      select id from customer_auth_challenges where metadata_delete_after <= statement_timestamp() order by metadata_delete_after limit 500)`);
    const sessions = await pool.query(`delete from customer_sessions where id in (
      select id from customer_sessions where metadata_delete_after <= statement_timestamp() order by metadata_delete_after limit 500)`);
    const rates = await pool.query(`delete from customer_auth_rate_limits where ctid in (
      select ctid from customer_auth_rate_limits where window_started_at < statement_timestamp()-interval '48 hours' limit 1000)`);
    const grantsTable = await pool.query<{ exists: boolean }>("select to_regclass('public.customer_order_access') is not null as exists");
    let identitiesDeleted = 0;
    if (grantsTable.rows[0]?.exists) {
      const identities = await pool.query(`delete from customer_identities where id in (
        select i.id from customer_identities i where not exists(select 1 from customer_sessions s where s.identity_id=i.id)
          and not exists(select 1 from customer_order_access g where g.identity_id=i.id) limit 500)`);
      identitiesDeleted = identities.rowCount ?? 0;
    } else {
      const identities = await pool.query(`delete from customer_identities where id in (
        select i.id from customer_identities i where not exists(select 1 from customer_sessions s where s.identity_id=i.id) limit 500)`);
      identitiesDeleted = identities.rowCount ?? 0;
    }
    const lag = await pool.query<{ seconds: number | null }>(`select greatest(0,coalesce(max(lag_seconds),0))::int as seconds from (
      select extract(epoch from statement_timestamp()-(expires_at+interval '5 minutes')) as lag_seconds from customer_auth_challenges
        where delivery_ciphertext is not null and expires_at <= statement_timestamp()-interval '5 minutes'
      union all select extract(epoch from statement_timestamp()-metadata_delete_after) from customer_auth_challenges where metadata_delete_after <= statement_timestamp()
      union all select extract(epoch from statement_timestamp()-metadata_delete_after) from customer_sessions where metadata_delete_after <= statement_timestamp()
      union all select extract(epoch from statement_timestamp()-(window_started_at+interval '48 hours')) from customer_auth_rate_limits where window_started_at <= statement_timestamp()-interval '48 hours'
      union all select extract(epoch from statement_timestamp()-(d.received_at+interval '30 days')) from email_delivery_events d
        join email_outbox e on e.id=d.outbox_id where e.event_type='customer.auth.otp'
          and d.received_at <= statement_timestamp()-interval '30 days'
      union all select extract(epoch from statement_timestamp()-(e.created_at+interval '30 days')) from email_outbox e
        where e.event_type='customer.auth.otp' and e.created_at <= statement_timestamp()-interval '30 days'
          and not exists(select 1 from email_delivery_events d where d.outbox_id=e.id and d.received_at > statement_timestamp()-interval '30 days')
    ) eligible`);
    return { ciphertextsErased: erased.rowCount ?? 0, deliveryEventsDeleted: events.rowCount ?? 0, outboxRowsDeleted: outbox.rowCount ?? 0,
      challengesDeleted: challenges.rowCount ?? 0, sessionsDeleted: sessions.rowCount ?? 0, identitiesDeleted, rateBucketsDeleted: rates.rowCount ?? 0,
      retentionLagSeconds: lag.rows[0]?.seconds ?? 0 };
  }

  async reserveDeliveryCapacity(): Promise<boolean> {
    const limit15m = Number(this.env.CUSTOMER_OTP_SEND_LIMIT_15M ?? DELIVERY_HARD_LIMIT_15M);
    const limitDaily = Number(this.env.CUSTOMER_OTP_SEND_LIMIT_1D ?? DELIVERY_HARD_LIMIT_1D);
    if (!Number.isInteger(limit15m) || limit15m < 1 || limit15m > DELIVERY_HARD_LIMIT_15M || !Number.isInteger(limitDaily) || limitDaily < 1 || limitDaily > DELIVERY_HARD_LIMIT_1D) throw new ServiceUnavailableException();
    return this.transaction(async (client) => {
      await this.lockSubjects(client, [{ scope: "global", subject: "sendbyte-otp" }]);
      const fifteenCount = await this.countLimit(client, "delivery_15m", "global", 15 * 60);
      const dayCount = await this.countLimit(client, "delivery_1d", "global", 24 * 60 * 60);
      if (fifteenCount >= limit15m || dayCount >= limitDaily) return false;
      await this.incrementLimit(client, "delivery_15m", "global");
      await this.incrementLimit(client, "delivery_1d", "global");
      return true;
    });
  }

  private async reserveOtpDeliveryCapacity(challengeId: string, outboxId: string, attempt: number, recipient: string): Promise<"reserved" | "full" | "stale" | "lease-short"> {
    const limit15m = Number(this.env.CUSTOMER_OTP_SEND_LIMIT_15M ?? DELIVERY_HARD_LIMIT_15M);
    const limitDaily = Number(this.env.CUSTOMER_OTP_SEND_LIMIT_1D ?? DELIVERY_HARD_LIMIT_1D);
    if (!Number.isInteger(limit15m) || limit15m < 1 || limit15m > DELIVERY_HARD_LIMIT_15M || !Number.isInteger(limitDaily) || limitDaily < 1 || limitDaily > DELIVERY_HARD_LIMIT_1D) throw new ServiceUnavailableException();
    return this.transaction(async (client) => {
      const challenge = await client.query("select id from customer_auth_challenges where id=$1 and delivery_outbox_id=$2 for update", [challengeId, outboxId]);
      if (!challenge.rowCount) return "stale";
      await this.lockSubjects(client, [{ scope: "global", subject: "sendbyte-otp" }]);
      // Lock the outbox row before checking eligibility. A later statement observes live
      // database time even when this lock had to wait past the challenge or lease deadline.
      const outbox = await client.query("select id from email_outbox where id=$1 for update", [outboxId]);
      if (!outbox.rowCount) return "stale";
      const renewed = await client.query(
        `update email_outbox e set claimed_until=statement_timestamp()+($4::int * interval '1 second'),updated_at=statement_timestamp()
          from customer_auth_challenges c
         where e.id=$1 and e.status='processing' and e.attempt_count=$2 and e.claimed_until > statement_timestamp()
           and c.id=$3 and c.delivery_outbox_id=e.id and c.consumed_at is null and c.superseded_at is null
           and c.expires_at > statement_timestamp()+($5::int * interval '1 second') and c.delivery_ciphertext is not null
           and e.recipient=c.canonical_email and c.canonical_email=$6 returning e.id`,
        [outboxId, attempt, challengeId, OTP_PROCESSING_LEASE_SECONDS, MIN_OTP_SEND_WINDOW_SECONDS, recipient],
      );
      if (!renewed.rowCount) return "stale";
      const current = await client.query<{ challenge_valid: boolean; lease_valid: boolean; send_window_valid: boolean }>(
        `select c.consumed_at is null and c.superseded_at is null and c.expires_at > clock_timestamp() as challenge_valid,
                e.claimed_until > clock_timestamp() as lease_valid,
                e.claimed_until > clock_timestamp()+($5::int * interval '1 second')
                  and c.expires_at > clock_timestamp()+($5::int * interval '1 second') as send_window_valid
           from customer_auth_challenges c join email_outbox e on e.id=c.delivery_outbox_id
          where c.id=$1 and c.delivery_ciphertext is not null and e.id=$2 and e.status='processing' and e.attempt_count=$3
            and e.recipient=c.canonical_email and c.canonical_email=$4`,
        [challengeId, outboxId, attempt, recipient, MIN_OTP_SEND_WINDOW_SECONDS],
      );
      if (!current.rowCount || !current.rows[0]?.challenge_valid) return "stale";
      if (!current.rows[0]?.lease_valid) return "stale";
      if (!current.rows[0]?.send_window_valid) return "lease-short";
      const fifteenCount = await this.countLimit(client, "delivery_15m", "global", 15 * 60);
      const dayCount = await this.countLimit(client, "delivery_1d", "global", 24 * 60 * 60);
      if (fifteenCount >= limit15m || dayCount >= limitDaily) return "full";
      await this.incrementLimit(client, "delivery_15m", "global");
      await this.incrementLimit(client, "delivery_1d", "global");
      return "reserved";
    });
  }

  async finishOtpOutbox(outboxId: string, challengeId: string, attempt: number, providerMessageId: string): Promise<boolean> {
    return this.transaction(async (client) => {
      const challenge = await client.query("select id from customer_auth_challenges where id=$1 and delivery_outbox_id=$2 for update", [challengeId, outboxId]);
      await client.query("select id from email_outbox where id=$1 for update", [outboxId]);
      const completed = await client.query(`update email_outbox set status='sent',
          delivery_status=case when delivery_status='queued' then 'sent' else delivery_status end,
          provider_message_id=coalesce(provider_message_id,$3),claimed_until=null,last_error_code=null,updated_at=clock_timestamp()
        where id=$1 and status='processing' and attempt_count=$2 and (provider_message_id is null or provider_message_id=$3) returning id`,
        [outboxId, attempt, providerMessageId]);
      let accepted = !!completed.rowCount;
      if (!accepted) {
        // A provider may accept after challenge cancellation. Persist that fact under the same
        // attempt fence while keeping the challenge and outbox cancellation terminal.
        const lateAcceptance = await client.query(`update email_outbox set
            delivery_status=case when delivery_status='queued' then 'sent' else delivery_status end,
            provider_message_id=coalesce(provider_message_id,$3),updated_at=clock_timestamp()
          where id=$1 and status='cancelled' and attempt_count=$2 and (provider_message_id is null or provider_message_id=$3) returning id`,
          [outboxId, attempt, providerMessageId]);
        accepted = !!lateAcceptance.rowCount;
      }
      if (!accepted) {
        const replay = await client.query(`update email_outbox set
            delivery_status=case when delivery_status='queued' then 'sent' else delivery_status end,
            provider_message_id=coalesce(provider_message_id,$3),updated_at=clock_timestamp()
          where id=$1 and status='sent' and attempt_count=$2 and (provider_message_id is null or provider_message_id=$3) returning id`,
          [outboxId, attempt, providerMessageId]);
        accepted = !!replay.rowCount;
      }
      if (accepted && challenge.rowCount) await client.query("update customer_auth_challenges set delivery_ciphertext=null,delivery_key_id=null where id=$1 and delivery_outbox_id=$2", [challengeId, outboxId]);
      return accepted;
    });
  }

  async cancelOtpOutbox(outboxId: string, challengeId: string, attempt: number): Promise<void> {
    await this.transaction(async (client) => {
      const challenge = await client.query("select id from customer_auth_challenges where id=$1 and delivery_outbox_id=$2 for update", [challengeId, outboxId]);
      await client.query("select id from email_outbox where id=$1 for update", [outboxId]);
      const cancelled = await client.query("update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2 and claimed_until > clock_timestamp()", [outboxId, attempt]);
      if (cancelled.rowCount && challenge.rowCount) await client.query("update customer_auth_challenges set delivery_ciphertext=null,delivery_key_id=null where id=$1 and delivery_outbox_id=$2", [challengeId, outboxId]);
    });
  }

  async retryOtpOutbox(outboxId: string, challengeId: string, attempt: number, delaySeconds: number, errorCode: string): Promise<boolean> {
    return this.transaction(async (client) => {
      const challenge = await client.query<{ valid: boolean }>(
        `select id,consumed_at is null and superseded_at is null and expires_at > statement_timestamp() and delivery_ciphertext is not null as valid
           from customer_auth_challenges where id=$1 and delivery_outbox_id=$2 for update`,
        [challengeId, outboxId],
      );
      const outbox = await client.query<{ valid: boolean }>(
        `select status='processing' and attempt_count=$2 and claimed_until > statement_timestamp() as valid
           from email_outbox where id=$1 for update`,
        [outboxId, attempt],
      );
      if (!outbox.rows[0]?.valid) return false;
      if (!challenge.rows[0]?.valid) {
        const cancelled = await client.query("update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2 and claimed_until > clock_timestamp()", [outboxId, attempt]);
        if (cancelled.rowCount) await client.query("update customer_auth_challenges set delivery_ciphertext=null,delivery_key_id=null where id=$1 and delivery_outbox_id=$2", [challengeId, outboxId]);
        return false;
      }
      const retried = await client.query(`update email_outbox set status='pending',claimed_until=null,available_at=clock_timestamp()+($3::int * interval '1 second'),
        last_error_code=$4,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2 and claimed_until > clock_timestamp()`, [outboxId, attempt, delaySeconds, errorCode]);
      return !!retried.rowCount;
    });
  }

}

export class CustomerAuthRateLimitError extends HttpException {
  constructor(retryAfterSeconds = RESEND_SECONDS) { super({ code: "RATE_LIMITED", retryAfterSeconds }, 429); }
}
export class CustomerAuthSessionError extends Error {}
