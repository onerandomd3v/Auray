import { Inject, Injectable, Optional } from "@nestjs/common";
import type { Pool } from "pg";
import { DATABASE_POOL } from "../database/readiness.js";
import { EMAIL_SENDER } from "../providers/providers.module.js";
import { ProviderError, type EmailDeliveryEvent, type EmailSender } from "../providers/contracts.js";
import { AdminAuthService } from "../admin-auth/admin-auth.service.js";
import { CustomerAuthService } from "../customer-auth/customer-auth.service.js";

const LEASE_SECONDS = 60;
const MAX_BATCH = 100;

@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool | undefined,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    @Optional() @Inject(AdminAuthService) private readonly adminAuth?: AdminAuthService,
    @Optional() @Inject(CustomerAuthService) private readonly customerAuth?: CustomerAuthService,
  ) {}

  /** Claim and deliver a bounded batch. Safe to run from multiple API workers. */
  async dispatch(limit = 25, retryFailed = false): Promise<{ sent: number; retried: number; failed: number; requeued: number; otpProviderAccepted: number; otpDurablySettled: number; otpUnsettledAccepted: number }> {
    const pool = this.poolOrThrow();
    const requested = Number.isFinite(limit) ? Math.trunc(limit) : 25;
    const count = Math.max(1, Math.min(MAX_BATCH, requested));
    const requeued = retryFailed
      ? (await pool.query("update email_outbox set status='pending',available_at=clock_timestamp(),claimed_until=null,last_error_code=null,updated_at=clock_timestamp() where status='failed' and event_type <> 'customer.auth.otp'")).rowCount ?? 0
      : 0;
    const claimed = await pool.query<{ id: string; key: string; type: string; recipient: string; senderEmail: string | null; payload: Record<string, unknown>; attempt: number }>(
      `with candidates as (
         select id from email_outbox where available_at <= clock_timestamp()
           and (status='pending' or (status='processing' and claimed_until < clock_timestamp()))
         order by available_at,created_at for update skip locked limit $1
       ) update email_outbox e set status='processing',sender_email=coalesce(e.sender_email,$3),claimed_until=clock_timestamp()+($2::int * interval '1 second'),
         attempt_count=e.attempt_count+1,updated_at=clock_timestamp()
         from candidates c where e.id=c.id
         returning e.id,e.idempotency_key as key,e.event_type as type,e.recipient,e.sender_email as "senderEmail",e.payload,e.attempt_count as attempt`, [count, LEASE_SECONDS, process.env.SENDBYTE_FROM ?? null]);
    let sent = 0; let retried = 0; let failed = 0;
    let otpProviderAccepted = 0; let otpDurablySettled = 0; let otpUnsettledAccepted = 0;
    for (const row of claimed.rows) {
      let otpChallengeId: string | undefined;
      let otpSendAccepted = false;
      try {
        const data = row.payload;
        if (row.type === "customer.auth.otp") otpChallengeId = typeof data.challengeId === "string" ? data.challengeId : undefined;
        if (!row.senderEmail) throw new ProviderError("SendByte", "configuration", false);
        if (row.type === "customer.auth.otp") {
          const message = otpChallengeId && this.customerAuth
            ? await this.customerAuth.createOtpMessage(otpChallengeId, row.id, row.attempt, row.recipient, row.senderEmail, row.key)
            : undefined;
          if (!message) {
            if (otpChallengeId && this.customerAuth) await this.customerAuth.cancelOtpOutbox(row.id, otpChallengeId, row.attempt);
            else await pool.query("update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2", [row.id, row.attempt]);
            continue;
          }
          const result = await this.sender.sendTransactional(message);
          otpSendAccepted = true;
          otpProviderAccepted++;
          const settled = await this.customerAuth!.finishOtpOutbox(row.id, otpChallengeId!, row.attempt, result.providerMessageId);
          if (settled) {
            otpDurablySettled++;
            sent++;
          } else {
            otpUnsettledAccepted++;
          }
          continue;
        }
        if (row.type.startsWith("customer.auth.")) {
          await pool.query("update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2", [row.id, row.attempt]);
          continue;
        }
        if (row.type === "admin.account_security.password_reset_requested" || row.type === "admin.account_security.email_verification_requested") {
          const challengeId = typeof data.challengeId === "string" ? data.challengeId : "";
          if (!this.adminAuth) throw new ProviderError("SendByte", "configuration", false);
          const email = await this.adminAuth.resolveAccountSecurityEmail(challengeId);
          if (!email || email.recipient !== row.recipient) {
            await pool.query("update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2", [row.id, row.attempt]);
            continue;
          }
          const result = await this.sender.sendTransactional({ to: email.recipient, from: row.senderEmail, subject: email.subject, html: email.html, idempotencyKey: row.key });
          let completed = await pool.query(`update email_outbox set status='sent',delivery_status='sent',provider_message_id=$2,
            claimed_until=null,last_error_code=null,updated_at=clock_timestamp()
            where id=$1 and status='processing' and attempt_count=$3`, [row.id, result.providerMessageId, row.attempt]);
          if (!completed.rowCount) {
            // A newer worker may have cancelled this challenge after claiming the row while this provider send was still in flight.
            // Preserve cancellation and the first provider ID; mark acceptance only if no later delivery event won the race.
            completed = await pool.query(`update email_outbox set provider_message_id=coalesce(provider_message_id,$2),
              delivery_status=case when delivery_status='queued' then 'sent' else delivery_status end,updated_at=clock_timestamp()
              where id=$1 and status='cancelled'`, [row.id, result.providerMessageId]);
          }
          if (completed.rowCount) sent++;
          continue;
        }
        const securityNotices: Record<string, { subject: string; html: string }> = {
          "admin.account_security.password_changed": { subject: "Auray Admin password changed", html: "<p>The password for your Auray Admin account was changed.</p><p>If you did not make this change, contact your account operator immediately.</p>" },
          "admin.account_security.password_recovered": { subject: "Auray Admin password recovery completed", html: "<p>The password for your Auray Admin account was reset.</p><p>If you did not make this change, contact your account operator immediately.</p>" },
          "admin.account_security.email_changed": { subject: "Auray Admin login email changed", html: "<p>The login email for your Auray Admin account was changed.</p><p>If you did not make this change, contact your account operator immediately.</p>" },
        };
        const securityNotice = securityNotices[row.type];
        if (securityNotice) {
          const result = await this.sender.sendTransactional({ to: row.recipient, from: row.senderEmail, ...securityNotice, idempotencyKey: row.key });
          const completed = await pool.query(`update email_outbox set status='sent',delivery_status='sent',provider_message_id=$2,
            claimed_until=null,last_error_code=null,updated_at=clock_timestamp()
            where id=$1 and status='processing' and attempt_count=$3`, [row.id, result.providerMessageId, row.attempt]);
          if (completed.rowCount) sent++;
          continue;
        }
        const reference = typeof data.orderReference === "string" ? data.orderReference : "your order";
        if (row.type === "admin_order.paid") {
          const client = await pool.connect();
          let ownerAddressLockAcquisitionStarted = false;
          let ownerAddressLockHeld = false;
          try {
            // This session lock is shared with verifyEmailChange. Keep it across provider I/O, but
            // avoid holding a transaction or row lock while waiting on SendByte.
            ownerAddressLockAcquisitionStarted = true;
            await client.query("select pg_advisory_lock(477,1)");
            ownerAddressLockHeld = true;
            ownerAddressLockAcquisitionStarted = false;
            const owner = await client.query<{ email: string }>("select email from admin_users where id=1");
            const currentOutbox = await client.query<{ id: string }>(
              "select id from email_outbox where id=$1 and status='processing' and attempt_count=$2", [row.id, row.attempt]);
            if (!currentOutbox.rows[0]) continue;
            if (!owner.rows[0] || owner.rows[0].email !== row.recipient) {
              await client.query(`update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp()
                where id=$1 and status='processing' and attempt_count=$2`, [row.id, row.attempt]);
              continue;
            }
            const detailUrl = adminOrderDetailUrl(reference);
            if (!detailUrl) throw new ProviderError("SendByte", "configuration", false, "admin_origin_invalid");
            const result = await this.sender.sendTransactional({
              to: row.recipient,
              from: row.senderEmail,
              subject: `New paid order — ${reference}`,
              html: renderOwnerPaidOrder(data, reference, detailUrl),
              idempotencyKey: row.key,
            });
            const completed = await client.query(`update email_outbox set status='sent',delivery_status='sent',provider_message_id=$3,
              claimed_until=null,last_error_code=null,updated_at=clock_timestamp()
              where id=$1 and status='processing' and attempt_count=$2`, [row.id, row.attempt, result.providerMessageId]);
            if (completed.rowCount) sent++;
          } finally {
            let discardConnection = ownerAddressLockAcquisitionStarted;
            try {
              if (ownerAddressLockHeld) {
                const unlocked = await client.query<{ pg_advisory_unlock: boolean }>("select pg_advisory_unlock(477,1)");
                ownerAddressLockHeld = false;
                if (unlocked.rows[0]?.pg_advisory_unlock !== true) discardConnection = true;
              }
            } catch {
              discardConnection = true;
            } finally {
              client.release(discardConnection);
            }
          }
          continue;
        }
        const amount = typeof data.productTotalKobo === "string" ? formatNgn(data.productTotalKobo) : "";
        const label = row.type === "guest_order.paid" ? "Payment confirmed" : row.type === "guest_order.status" ? "Order update" : "Order received";
        const orderStatus = typeof data.orderStatus === "string" ? data.orderStatus.replaceAll("_", " ") : undefined;
        const fulfilmentStatus = row.type === "guest_order.status" && typeof data.fulfilmentStatus === "string"
          ? data.fulfilmentStatus.replaceAll("_", " ")
          : undefined;
        const statusDetails = [orderStatus && `Order status: ${orderStatus}`, fulfilmentStatus && `Fulfilment status: ${fulfilmentStatus}`]
          .filter(Boolean)
          .map((status) => escapeHtml(status!))
          .join(". ");
        const result = await this.sender.sendTransactional({
          to: row.recipient, from: row.senderEmail,
          subject: `${label} · ${reference}`,
          html: `<p>${label} for order <strong>${escapeHtml(reference)}</strong>${statusDetails ? `: ${statusDetails}.` : "."}</p>${amount ? `<p>Product total: ${escapeHtml(amount)}</p>` : ""}`,
          idempotencyKey: row.key,
        });
        const completed = await pool.query(`update email_outbox set status='sent',delivery_status='sent',provider_message_id=$2,
          claimed_until=null,last_error_code=null,updated_at=clock_timestamp()
          where id=$1 and status='processing' and attempt_count=$3`, [row.id, result.providerMessageId, row.attempt]);
        if (completed.rowCount) sent++;
      } catch (error) {
        if (row.type === "customer.auth.otp") {
          if (otpSendAccepted) {
            otpUnsettledAccepted++;
            continue;
          }
          if (error instanceof ProviderError && !error.retryable) {
            if (otpChallengeId && this.customerAuth) await this.customerAuth.cancelOtpOutbox(row.id, otpChallengeId, row.attempt);
            else await pool.query("update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2", [row.id, row.attempt]);
            failed++;
            continue;
          }
          const backoffSeconds = Math.min(3600, 15 * (2 ** Math.min(row.attempt - 1, 8)));
          const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code.slice(0, 80) : "provider_unavailable";
          if (otpChallengeId && this.customerAuth) {
            if (await this.customerAuth.retryOtpOutbox(row.id, otpChallengeId, row.attempt, backoffSeconds, code)) retried++;
          } else {
            const retry = await pool.query(`update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$2`, [row.id, row.attempt]);
            if (retry.rowCount) failed++;
          }
          continue;
        }
        if (error instanceof ProviderError && !error.retryable) {
          const code = error.code ?? error.kind;
          const markedFailed = await pool.query(`update email_outbox set status='failed',claimed_until=null,last_error_code=$2,updated_at=clock_timestamp()
            where id=$1 and status='processing' and attempt_count=$3`, [row.id, code.slice(0, 80), row.attempt]);
          if (markedFailed.rowCount) failed++;
          continue;
        }
        const backoffSeconds = Math.min(3600, 15 * (2 ** Math.min(row.attempt - 1, 8)));
        const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code.slice(0, 80) : "provider_unavailable";
        const released = await pool.query(`update email_outbox set status='pending',claimed_until=null,available_at=clock_timestamp()+($2::int * interval '1 second'),
          last_error_code=$3,updated_at=clock_timestamp() where id=$1 and status='processing' and attempt_count=$4`, [row.id, backoffSeconds, code, row.attempt]);
        if (released.rowCount) retried++;
      }
    }
    return { sent, retried, failed, requeued, otpProviderAccepted, otpDurablySettled, otpUnsettledAccepted };
  }

  /** Signature verification is performed by the adapter before this method is called. */
  async recordDelivery(event: EmailDeliveryEvent): Promise<{ duplicate: boolean; matched: boolean }> {
    if (!event.eventId || !event.providerMessageId) return { duplicate: false, matched: false };
    const pool = this.poolOrThrow();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const outbox = await client.query<{ id: string }>("select id from email_outbox where provider_message_id=$1 for update", [event.providerMessageId]);
      if (!outbox.rows[0]) { await client.query("commit"); return { duplicate: false, matched: false }; }
      const insert = await client.query(`insert into email_delivery_events (outbox_id,provider,provider_event_id,event_type,occurred_at)
        values ($1,'sendbyte',$2,$3,$4) on conflict (provider,provider_event_id) do nothing returning id`,
        [outbox.rows[0].id, event.eventId, event.status, event.createdAt ?? new Date()]);
      if (!insert.rows.length) { await client.query("commit"); return { duplicate: true, matched: true }; }
      if (event.status !== "unknown") await client.query(`update email_outbox set delivery_status=case
        when $2='complained' and delivery_status='delivered' then 'complained'
        when delivery_status in ('delivered','bounced','complained') then delivery_status else $2 end,
        delivered_at=case when $2='delivered' and delivery_status not in ('bounced','complained')
          then coalesce(delivered_at,clock_timestamp()) else delivered_at end,
        updated_at=clock_timestamp() where id=$1`, [outbox.rows[0].id, event.status]);
      await client.query("commit");
      return { duplicate: false, matched: true };
    } catch (error) { await client.query("rollback"); throw error; }
    finally { client.release(); }
  }

  private poolOrThrow(): Pool { if (!this.pool) throw new Error("Database is unavailable."); return this.pool; }
}

function escapeHtml(value: string): string { return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!); }
function formatNgn(koboText: string): string {
  if (!/^\d+$/.test(koboText)) return "";
  const kobo = BigInt(koboText);
  const whole = new Intl.NumberFormat("en-NG").format(kobo / 100n);
  const fraction = (kobo % 100n).toString().padStart(2, "0");
  return `NGN ${whole}.${fraction}`;
}

function renderOwnerPaidOrder(data: Record<string, unknown>, reference: string, detailUrl: string): string {
  const customerName = typeof data.customerName === "string" ? data.customerName : "Customer";
  const amount = typeof data.productTotalKobo === "string" ? formatNgn(data.productTotalKobo) : "";
  const itemCount = typeof data.purchasedItemCount === "number" && Number.isInteger(data.purchasedItemCount)
    ? data.purchasedItemCount
    : null;
  const dateValue = typeof data.orderDate === "string" ? new Date(data.orderDate) : null;
  const orderDate = dateValue && !Number.isNaN(dateValue.getTime())
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(dateValue)
    : null;
  return `<p>Product payment has been verified for a new order.</p>` +
    `<p><strong>Order reference:</strong> ${escapeHtml(reference)}<br>` +
    `<strong>Customer:</strong> ${escapeHtml(customerName)}<br>` +
    `${amount ? `<strong>Product total paid:</strong> ${escapeHtml(amount)}<br>` : ""}` +
    `${itemCount === null ? "" : `<strong>Purchased items:</strong> ${itemCount}<br>`}` +
    `${orderDate ? `<strong>Order date:</strong> ${escapeHtml(orderDate)}` : ""}</p>` +
    `<p><a href="${escapeHtml(detailUrl)}">View order in Auray Admin</a></p>`;
}

function adminOrderDetailUrl(reference: string): string | null {
  try {
    const origin = process.env.ADMIN_AUTH_ORIGIN;
    if (!origin) return null;
    const base = new URL(origin);
    const secureProductionOrigin = process.env.NODE_ENV !== "production" || base.protocol === "https:";
    if (!(base.protocol === "http:" || base.protocol === "https:") || !secureProductionOrigin || base.origin !== origin || base.username || base.password) return null;
    return new URL(`/orders/${encodeURIComponent(reference)}`, base).toString();
  } catch {
    return null;
  }
}
