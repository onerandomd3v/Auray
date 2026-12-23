import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { Pool, type PoolClient } from "pg";
import { test } from "node:test";
import sharp from "sharp";
import { DatabaseReadinessService } from "../../src/database/readiness.js";
import { McpService } from "../../src/mcp/mcp.service.js";
import { McpPersistenceService } from "../../src/mcp/mcp-persistence.service.js";
import { McpWriteAdapters } from "../../src/mcp/mcp-write-adapters.js";
import { MCP_WRITE_CAPABILITIES, mcpWriteOperationIdentity, type McpWriteActor } from "../../src/mcp/mcp-write-capabilities.js";
import { oidcRecordLookupKey, PostgresOidcAdapter } from "../../src/mcp/postgres-oidc-adapter.js";
import type { AdminAuthService } from "../../src/admin-auth/admin-auth.service.js";
import type Provider from "oidc-provider";
import { CatalogueService, PRODUCT_CURSOR_MAX_LENGTH } from "../../src/catalogue/catalogue.service.js";
import { InventoryReservationService } from "../../src/inventory/inventory-reservation.service.js";
import { queryInventoryAnalytics } from "../../src/analytics/queries/inventory-analytics.js";
import { INITIAL_POLICY_CONTENT_SHA256, INITIAL_POLICY_FILE_PATH, INITIAL_POLICY_SOURCE_COMMIT, INITIAL_POLICY_SOURCE_PATH, PolicyService, type PolicyTransaction } from "../../src/policies/policy.service.js";
import { POLICY_DOCUMENTS, serializePolicyBundle } from "../../src/policies/policy-bundle.js";
import { CommerceService } from "../../src/commerce/commerce.service.js";
import { PaymentService } from "../../src/commerce/payment.service.js";
import { RefundService } from "../../src/commerce/refund.service.js";
import { FulfilmentService } from "../../src/commerce/fulfilment.service.js";
import { AdminOrdersService } from "../../src/commerce/admin-orders.service.js";
import { OperationsAnalyticsService } from "../../src/analytics/queries/operations-analytics.service.js";
import { FinancialAnalyticsService } from "../../src/analytics/queries/financial-analytics.service.js";
import { parseReportingPeriod } from "../../src/analytics/reporting-period.js";
import { CustomersService } from "../../src/customers/customers.service.js";
import { lockCustomerIdentityContacts, normalizeCustomerIdentity } from "../../src/customers/customer-identity.js";
import { financialFactsSql, type FinancialFactRow } from "../../src/reporting/financial-facts.js";
import { ProviderError, type EmailSender } from "../../src/providers/contracts.js";
import { BachsPaymentGateway } from "../../src/providers/bachs.adapter.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import * as commerceSchema from "../../src/database/schema.js";
import type { AddressInfo } from "node:net";
import { AppModule } from "../../src/app.module.js";
import { createApiApplication } from "../../src/main.js";
import { AdminAuthService, hashPassword, matchingTotpStep } from "../../src/admin-auth/admin-auth.service.js";
import { performOperatorRecovery } from "../../src/admin-auth/operator-recovery.js";
import { ProductMediaService } from "../../src/catalogue/product-media.service.js";
import type { ObjectStorage } from "../../src/providers/contracts.js";
import { canonicalCustomerEmail, CustomerAuthRateLimitError, CustomerAuthService, CustomerAuthSessionError } from "../../src/customer-auth/customer-auth.service.js";
import { decryptDeliveryMaterial, randomToken, signClientIp } from "../../src/customer-auth/customer-auth-crypto.js";

async function waitForLockWaiters(pool: Pool, expected: number, pattern: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from pg_stat_activity
       where application_name = 'auray-api-integration-test'
         and pid <> pg_backend_pid() and state = 'active'
         and wait_event_type = 'Lock' and query ilike $1`,
      [`%${pattern}%`],
    );
    if (Number(rows[0]?.count ?? 0) >= expected) return;
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 25));
  }
  assert.fail(`timed out waiting for ${expected} PostgreSQL lock waiters on ${pattern}`);
}

async function waitForPostgresWaitEvent(pool: Pool, event: string, pattern: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from pg_stat_activity
       where application_name = 'auray-api-integration-test'
         and pid <> pg_backend_pid() and state = 'active' and wait_event = $1 and query ilike $2`,
      [event, pattern],
    );
    if (Number(rows[0]?.count ?? 0) >= 1) return;
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 20));
  }
  assert.fail(`timed out waiting for PostgreSQL event ${event} on ${pattern}`);
}

async function waitForAdvisoryLockWaiters(pool: Pool, expected: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ count:string }>(
      `select count(*)::text as count from pg_stat_activity where pid<>pg_backend_pid() and state='active'
         and wait_event_type='Lock' and query ilike '%pg_advisory_xact_lock%'`);
    if (Number(rows[0]?.count ?? 0) >= expected) return;
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 25));
  }
  assert.fail(`timed out waiting for ${expected} PostgreSQL advisory-lock waiters`);
}

async function waitForBackfillRowLockWaiter(pool: Pool, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ count:string }>(
      `select count(*)::text as count from pg_stat_activity where application_name='auray-customer-backfill'
         and pid<>pg_backend_pid() and state='active' and wait_event_type='Lock' and query ilike '%for update%'`);
    if (Number(rows[0]?.count ?? 0) >= 1) return;
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 25));
  }
  assert.fail("timed out waiting for the customer backfill to lock and reload candidate orders");
}

function runApiScript(name: string, env: NodeJS.ProcessEnv, timeout = 15_000, args: string[] = []) {
  return spawnSync(process.execPath, [
    "--import",
    "tsx",
    resolve(process.cwd(), "scripts", name),
    ...args,
  ], { cwd: process.cwd(), env: { ...process.env, ...env }, encoding: "utf8", timeout });
}

function runApiScriptAsync(name: string, env: NodeJS.ProcessEnv, timeout = 15_000, args: string[] = []): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, ["--import", "tsx", resolve(process.cwd(), "scripts", name), ...args], {
      cwd: process.cwd(), env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeout);
    child.once("error", (error) => { clearTimeout(timer); rejectRun(error); });
    child.once("close", (code) => { clearTimeout(timer); resolveRun({ status: code, stdout, stderr }); });
  });
}

function hasApiError(error: unknown, status: number, code: string): boolean {
  if (typeof error !== "object" || error === null || !("getStatus" in error) || typeof (error as { getStatus?: unknown }).getStatus !== "function" ||
      !("getResponse" in error) || typeof (error as { getResponse?: unknown }).getResponse !== "function") return false;
  const response = (error as { getResponse(): unknown }).getResponse();
  return (error as { getStatus(): number }).getStatus() === status && typeof response === "object" && response !== null &&
    "code" in response && (response as { code?: unknown }).code === code;
}

function totpCode(secret: string, timeMs = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0; let value = 0; const bytes: number[] = [];
  for (const character of secret) { value = (value << 5) | alphabet.indexOf(character); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(timeMs / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

function wrongTotpCode(secret: string, timeMs = Date.now()): string {
  for (let candidate = 0; candidate < 1_000_000; candidate += 1) {
    const code = candidate.toString().padStart(6, "0");
    if (matchingTotpStep(secret, code, timeMs) === undefined) return code;
  }
  throw new Error("No invalid TOTP code exists for the test window.");
}

function policyBundleContent(marker: string): string {
  return serializePolicyBundle(POLICY_DOCUMENTS.map(({ slug }) => ({ slug, content: `# ${slug}\n\n${marker}` })));
}

function policyBundleWithFirstDocument(content: string): string {
  return serializePolicyBundle(POLICY_DOCUMENTS.map(({ slug }, index) => ({
    slug,
    content: index === 0 ? content : `# ${slug}`,
  })));
}

async function rollbackAndRelease(client: PoolClient): Promise<void> {
  try {
    await client.query("rollback");
  } catch (error) {
    client.release(true);
    throw error;
  }
  client.release();
}

async function rewindMcpWriteRevisionMigration(client: PoolClient, hash: string): Promise<void> {
  await client.query("drop trigger if exists products_bump_category_revision on products");
  await client.query("drop trigger if exists product_media_bump_product_revision on product_media");
  await client.query("drop trigger if exists product_variants_bump_product_revision on product_variants");
  await client.query("drop trigger if exists variant_stock_revision_before_update on variant_stock");
  await client.query("drop trigger if exists product_variants_revision_before_update on product_variants");
  await client.query("drop trigger if exists products_revision_before_update on products");
  await client.query("drop trigger if exists product_categories_revision_before_update on product_categories");
  await client.query("drop function if exists bump_category_revision_for_product_assignment()");
  await client.query("drop function if exists bump_catalogue_product_revision()");
  await client.query("drop function if exists increment_mcp_write_revision()");
  await client.query("alter table product_categories drop column if exists revision");
  await client.query("alter table products drop column if exists revision");
  await client.query("alter table product_variants drop column if exists revision");
  await client.query("alter table variant_stock drop column if exists revision");
  await client.query("delete from drizzle.__drizzle_migrations where hash=$1", [hash]);
}

async function rewindCustomerAuthMigration(client: PoolClient, hashes: string[]): Promise<void> {
  await client.query("drop trigger if exists refund_attempts_v2_final_fee_evidence_check on refund_attempts");
  await client.query("drop function if exists refund_attempts_v2_final_fee_evidence_guard()");
  await client.query("alter table if exists refund_attempts drop constraint if exists refund_attempts_v2_success_fee_evidence_check");
  await client.query("alter table if exists refund_attempts drop constraint if exists refund_attempts_fee_policy_version_check");
  await client.query("alter table if exists refund_attempts drop column if exists fee_policy_version");
  await client.query("drop trigger if exists email_delivery_events_append_only on email_delivery_events");
  await client.query("delete from email_delivery_events using email_outbox where email_delivery_events.outbox_id=email_outbox.id and email_outbox.event_type='customer.auth.otp'");
  await client.query("delete from email_outbox where event_type='customer.auth.otp'");
  await client.query("drop function if exists auray_customer_auth_delivery_event_retention()");
  await client.query("drop trigger if exists customer_order_access_lifecycle on customer_order_access");
  await client.query("drop function if exists auray_customer_order_access_lifecycle()");
  await client.query("create trigger email_delivery_events_append_only before update or delete on email_delivery_events for each row execute function auray_reject_immutable_mutation()");
  await client.query("drop table if exists customer_order_access");
  await client.query("drop index if exists guest_order_tokens_id_order_id_uq");
  await client.query("drop table if exists customer_sessions, customer_auth_challenges, customer_auth_rate_limits, customer_identities");
  await client.query("drop index if exists email_outbox_customer_auth_cleanup_idx");
  await client.query("delete from drizzle.__drizzle_migrations where hash = any($1::text[])", [hashes]);
}

test("commerce migrations apply repeatedly and enforce database invariants", async (context) => {
  const connectionString = process.env.AURAY_TEST_DATABASE_URL;
  assert.ok(connectionString, "AURAY_TEST_DATABASE_URL is required for database integration tests");
  const target = new URL(connectionString);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "test database must be local");
  assert.equal(target.pathname, "/auray_test", "tests may only use the dedicated auray_test database");

  const pool = new Pool({ connectionString, application_name: "auray-api-integration-test", max: 32, statement_timeout: 10_000 });
  context.after(async () => pool.end());
  const readiness = new DatabaseReadinessService(pool);
  assert.equal(await readiness.isReady(), true, "readiness should succeed against the isolated PostgreSQL test database");
  const db = drizzle(pool, { schema: commerceSchema });
  const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

  await migrate(db, { migrationsFolder });
  await migrate(db, { migrationsFolder });
  const customerKeys = {
    otp: randomBytes(32).toString("base64url"),
    delivery: randomBytes(32).toString("base64url"),
    rate: randomBytes(32).toString("base64url"),
    ip: randomBytes(32),
    bff: randomBytes(32).toString("base64url"),
    cursor: randomBytes(32).toString("base64url"),
  };
  const customerEnv = {
    CUSTOMER_AUTH_ENABLED: "true",
    CUSTOMER_ORDER_ACCESS_ENABLED: "false",
    AURAY_STOREFRONT_ORIGIN: "http://localhost:3000",
    CUSTOMER_OTP_HMAC_KEYS: JSON.stringify({ current: customerKeys.otp }),
    CUSTOMER_OTP_HMAC_ACTIVE_KEY_ID: "current",
    CUSTOMER_DELIVERY_ENCRYPTION_KEYS: JSON.stringify({ current: customerKeys.delivery }),
    CUSTOMER_DELIVERY_ENCRYPTION_ACTIVE_KEY_ID: "current",
    CUSTOMER_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ current: customerKeys.rate }),
    CUSTOMER_RATE_LIMIT_HMAC_ACTIVE_KEY_ID: "current",
    CUSTOMER_CLIENT_IP_HMAC_KEY: customerKeys.ip.toString("base64url"),
    CUSTOMER_AUTH_BFF_KEYS: JSON.stringify({ current: customerKeys.bff }),
    CUSTOMER_ORDER_CURSOR_HMAC_KEY: customerKeys.cursor,
  } as NodeJS.ProcessEnv;
  const customerIp = "127.0.0.1";
  const customerRequest = {
    headers: {
      origin: "http://localhost:3000",
      "x-auray-client-ip": customerIp,
      "x-auray-client-ip-signature": signClientIp(customerKeys.ip, customerIp),
    },
  };
  const customerRequestForIp = (ip: string) => ({
    headers: {
      origin: "http://localhost:3000",
      "x-auray-client-ip": ip,
      "x-auray-client-ip-signature": signClientIp(customerKeys.ip, ip),
    },
  });
  const customerAuth = new CustomerAuthService(pool, customerEnv);
  const rotatedOtpKey = randomBytes(32).toString("base64url");
  const rotatedRateKey = randomBytes(32).toString("base64url");
  const dualKeyEnv = {
    ...customerEnv,
    CUSTOMER_OTP_HMAC_KEYS: JSON.stringify({ current: customerKeys.otp, next: rotatedOtpKey }),
    CUSTOMER_OTP_HMAC_ACTIVE_KEY_ID: "next",
    CUSTOMER_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ current: customerKeys.rate, next: rotatedRateKey }),
    CUSTOMER_RATE_LIMIT_HMAC_ACTIVE_KEY_ID: "next",
  } as NodeJS.ProcessEnv;
  const dualOldActiveEnv = { ...dualKeyEnv, CUSTOMER_OTP_HMAC_ACTIVE_KEY_ID: "current", CUSTOMER_RATE_LIMIT_HMAC_ACTIVE_KEY_ID: "current" } as NodeJS.ProcessEnv;
  const dualOldActiveAuth = new CustomerAuthService(pool, dualOldActiveEnv);
  const dualKeyAuth = new CustomerAuthService(pool, dualKeyEnv);
  const customerEmail = `auth-${randomUUID()}@example.test`;
  const customerFlow = randomToken();
  const challengeResponse = await customerAuth.requestCode(customerEmail, customerFlow, customerRequest);
  assert.deepEqual(Object.keys(challengeResponse).sort(), ["accepted", "challengeId", "retryAfterSeconds"], "challenge responses do not expose the OTP or an identity credential");
  const challengeRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string; delivery_key_id: string; delivery_outbox_id: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext,delivery_key_id,delivery_outbox_id from customer_auth_challenges where id=$1",
    [challengeResponse.challengeId],
  );
  assert.equal(challengeRow.rows.length, 1);
  const challenge = challengeRow.rows[0]!;
  await pool.query("update email_outbox set available_at=to_timestamp(0) where id=$1", [challenge.delivery_outbox_id]);
  const otp = decryptDeliveryMaterial(Buffer.from(customerKeys.delivery, "base64url"), challengeResponse.challengeId, challenge.flow_id_hash, challenge.canonical_email, challenge.delivery_ciphertext);
  assert.match(otp ?? "", /^\d{6}$/);
  const outbox = await pool.query<{ payload: Record<string, unknown>; recipient: string }>("select payload,recipient from email_outbox where id=$1", [challenge.delivery_outbox_id]);
  assert.deepEqual(Object.keys(outbox.rows[0]!.payload), ["challengeId"], "OTP remains encrypted in the challenge, outside generic outbox payloads");
  assert.equal(outbox.rows[0]!.recipient, customerEmail);
  const retiredKeyEnv = { ...dualKeyEnv,
    CUSTOMER_OTP_HMAC_KEYS: JSON.stringify({ next: rotatedOtpKey }),
    CUSTOMER_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ next: rotatedRateKey }),
  } as NodeJS.ProcessEnv;
  const retiredKeyAuth = new CustomerAuthService(pool, retiredKeyEnv);
  const previousSendByteFrom = process.env.SENDBYTE_FROM;
  process.env.SENDBYTE_FROM = "orders@example.test";
  const sentOtpMessages: Array<{ to: string; subject: string; html: string; maxAttempts?: number }> = [];
  try {
    const otpNotifications = new NotificationsService(pool, {
      sendTransactional: async (message) => { sentOtpMessages.push(message); return { providerMessageId: `synthetic-otp-${randomUUID()}` }; },
    } as EmailSender, undefined, customerAuth);
    const dispatch = await otpNotifications.dispatch(100);
    assert.ok(dispatch.sent >= 1, "the existing outbox dispatcher delivers an eligible OTP through its dedicated branch");
  } finally {
    if (previousSendByteFrom === undefined) delete process.env.SENDBYTE_FROM;
    else process.env.SENDBYTE_FROM = previousSendByteFrom;
  }
  assert.deepEqual(sentOtpMessages.filter((message) => message.to === customerEmail), [{
    to: customerEmail,
    subject: "Your Auray sign-in code",
    html: `<p>Use ${otp} to sign in to your Auray order portal. It expires in five minutes. If you did not request it, ignore this email. Never share this code.</p>`,
    idempotencyKey: `customer-auth:${challengeResponse.challengeId}`,
    maxAttempts: 1,
    from: "orders@example.test",
  }], "the eligible OTP is delivered once with the approved template and a single provider attempt");
  const deliveredChallenge = await pool.query<{ delivery_ciphertext: string | null }>("select delivery_ciphertext from customer_auth_challenges where id=$1", [challengeResponse.challengeId]);
  assert.equal(deliveredChallenge.rows[0]?.delivery_ciphertext, null, "successful OTP delivery erases encrypted delivery material");

  const cancelledDuringSendEmail = `cancelled-send-${randomUUID()}@example.test`;
  const cancelledDuringSend = await customerAuth.requestCode(cancelledDuringSendEmail, randomToken(), customerRequest);
  const cancelledRow = await pool.query<{ outbox_id: string }>("select delivery_outbox_id as outbox_id from customer_auth_challenges where id=$1", [cancelledDuringSend.challengeId]);
  const cancelledOutboxId = cancelledRow.rows[0]!.outbox_id;
  const acceptedProviderId = `accepted-after-cancel-${randomUUID()}`;
  const earlyDeliveryEvent = `early-delivery-${randomUUID()}`;
  await pool.query("update email_outbox set status='processing',attempt_count=1,claimed_until=clock_timestamp()+interval '60 seconds' where id=$1", [cancelledOutboxId]);
  const raceNotifications = new NotificationsService(pool, {} as EmailSender);
  assert.deepEqual(await raceNotifications.recordDelivery({ providerMessageId: acceptedProviderId, eventId: earlyDeliveryEvent, status: "delivered" }),
    { duplicate: false, matched: false }, "a provider webhook before settlement is not attached to an unidentified message");
  await pool.query("update customer_auth_challenges set superseded_at=clock_timestamp(),delivery_ciphertext=null,delivery_key_id=null where id=$1", [cancelledDuringSend.challengeId]);
  await pool.query("update email_outbox set status='cancelled',claimed_until=null where id=$1", [cancelledOutboxId]);
  assert.equal(await customerAuth.finishOtpOutbox(cancelledOutboxId, cancelledDuringSend.challengeId, 1, acceptedProviderId), true,
    "accepted provider delivery is recorded after the fenced processing update loses to challenge cancellation");
  assert.equal(await customerAuth.finishOtpOutbox(cancelledOutboxId, cancelledDuringSend.challengeId, 1, acceptedProviderId), true,
    "replaying the same accepted provider result remains idempotent");
  const lateAccepted = await pool.query<{ status: string; delivery_status: string; provider_message_id: string | null; attempt_count: number }>(
    "select status,delivery_status,provider_message_id,attempt_count from email_outbox where id=$1", [cancelledOutboxId]);
  assert.equal(lateAccepted.rows[0]?.status, "cancelled", "late provider acceptance never resurrects a cancelled challenge");
  assert.equal(lateAccepted.rows[0]?.delivery_status, "sent");
  assert.equal(lateAccepted.rows[0]?.provider_message_id, acceptedProviderId, "provider acceptance is recorded despite a zero-row processing update");
  const cancelledChallenge = await pool.query<{ superseded_at: Date | null; delivery_ciphertext: string | null }>(
    "select superseded_at,delivery_ciphertext from customer_auth_challenges where id=$1", [cancelledDuringSend.challengeId]);
  assert.ok(cancelledChallenge.rows[0]?.superseded_at);
  assert.equal(cancelledChallenge.rows[0]?.delivery_ciphertext, null, "settlement preserves cancelled challenge cleanup");
  assert.deepEqual(await raceNotifications.recordDelivery({ providerMessageId: acceptedProviderId, eventId: earlyDeliveryEvent, status: "delivered" }),
    { duplicate: false, matched: true }, "provider retry attaches its event after accepted-message identity is stored");
  assert.deepEqual(await raceNotifications.recordDelivery({ providerMessageId: acceptedProviderId, eventId: earlyDeliveryEvent, status: "delivered" }),
    { duplicate: true, matched: true }, "delivery event retry remains idempotent");
  const webhookSettled = await pool.query<{ delivery_status: string; events: number }>(
    "select delivery_status,(select count(*)::int from email_delivery_events where outbox_id=e.id) as events from email_outbox e where id=$1", [cancelledOutboxId]);
  assert.equal(webhookSettled.rows[0]?.delivery_status, "delivered", "the delivery event wins over the earlier acceptance state");
  assert.equal(webhookSettled.rows[0]?.events, 1, "the event ledger contains one deduplicated delivery");

  const staleSettlement = await customerAuth.requestCode(`stale-settlement-${randomUUID()}@example.test`, randomToken(), customerRequest);
  const staleOutboxId = (await pool.query<{ id: string }>("select delivery_outbox_id as id from customer_auth_challenges where id=$1", [staleSettlement.challengeId])).rows[0]!.id;
  await pool.query("update email_outbox set status='processing',attempt_count=2,claimed_until=clock_timestamp()+interval '60 seconds' where id=$1", [staleOutboxId]);
  assert.equal(await customerAuth.finishOtpOutbox(staleOutboxId, staleSettlement.challengeId, 1, `stale-${randomUUID()}`), false,
    "an older attempt cannot settle a newer lease");
  assert.equal(await customerAuth.finishOtpOutbox(staleOutboxId, staleSettlement.challengeId, 2, `current-${randomUUID()}`), true,
    "the currently fenced attempt records provider acceptance");

  const independentFlow = randomToken();
  const independentChallenge = await customerAuth.requestCode(customerEmail, independentFlow, customerRequest);
  const independentRow = await pool.query<{ delivery_outbox_id: string }>("select delivery_outbox_id from customer_auth_challenges where id=$1", [independentChallenge.challengeId]);
  const independentOutboxId = independentRow.rows[0]!.delivery_outbox_id;

  const oldMacEmail = `old-mac-${randomUUID()}@example.test`;
  const oldMacFlow = randomToken();
  const oldMacChallenge = await customerAuth.requestCode(oldMacEmail, oldMacFlow, customerRequestForIp("127.0.0.2"));
  const oldMacRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string; delivery_outbox_id: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext,delivery_outbox_id from customer_auth_challenges where id=$1", [oldMacChallenge.challengeId]);
  const oldMacOtp = decryptDeliveryMaterial(Buffer.from(customerKeys.delivery, "base64url"), oldMacChallenge.challengeId,
    oldMacRow.rows[0]!.flow_id_hash, oldMacRow.rows[0]!.canonical_email, oldMacRow.rows[0]!.delivery_ciphertext)!;
  const rotatedMacSession = await dualKeyAuth.verifyCode(oldMacChallenge.challengeId, oldMacOtp, oldMacFlow, customerRequestForIp("127.0.0.2"));
  assert.ok(rotatedMacSession, "a retained previous OTP HMAC key verifies challenges issued before rotation");

  const retiredMacEmail = `retired-mac-${randomUUID()}@example.test`;
  const retiredMacFlow = randomToken();
  const retiredMacChallenge = await customerAuth.requestCode(retiredMacEmail, retiredMacFlow, customerRequestForIp("127.0.0.3"));
  const retiredMacRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string; delivery_outbox_id: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext,delivery_outbox_id from customer_auth_challenges where id=$1", [retiredMacChallenge.challengeId]);
  const retiredMacOtp = decryptDeliveryMaterial(Buffer.from(customerKeys.delivery, "base64url"), retiredMacChallenge.challengeId,
    retiredMacRow.rows[0]!.flow_id_hash, retiredMacRow.rows[0]!.canonical_email, retiredMacRow.rows[0]!.delivery_ciphertext)!;
  assert.equal(await retiredKeyAuth.verifyCode(retiredMacChallenge.challengeId, retiredMacOtp, retiredMacFlow, customerRequestForIp("127.0.0.3")), undefined,
    "retiring a previous OTP HMAC key makes its outstanding challenge unverifiable");
  await pool.query("delete from email_outbox where id=$1", [retiredMacRow.rows[0]!.delivery_outbox_id]);
  await pool.query("delete from customer_auth_challenges where id=$1", [retiredMacChallenge.challengeId]);
  await pool.query("update email_outbox set status='processing',attempt_count=1,claimed_until=clock_timestamp()+interval '60 seconds' where id=$1", [independentOutboxId]);
  const capacityLock = await pool.connect();
  await capacityLock.query("begin");
  await capacityLock.query("select pg_advisory_xact_lock(hashtextextended($1,614229))", [JSON.stringify(["global", "sendbyte-otp"])]);
  const beforeStaleReservation = await pool.query<{ scope: string; count: string }>("select scope,sum(request_count)::text as count from customer_auth_rate_limits where scope in ('delivery_15m','delivery_1d') group by scope order by scope");
  const staleDelivery = customerAuth.createOtpMessage(independentChallenge.challengeId, independentOutboxId, 1, customerEmail, "orders@example.test", `customer-auth:${independentChallenge.challengeId}`);
  try {
    await waitForAdvisoryLockWaiters(pool, 1);
    await pool.query("update email_outbox set status='cancelled',claimed_until=null where id=$1", [independentOutboxId]);
  } finally {
    await capacityLock.query("commit");
    capacityLock.release();
  }
  assert.equal(await staleDelivery, undefined, "OTP delivery is revalidated after waiting for global capacity");
  const afterStaleReservation = await pool.query<{ scope: string; count: string }>("select scope,sum(request_count)::text as count from customer_auth_rate_limits where scope in ('delivery_15m','delivery_1d') group by scope order by scope");
  assert.deepEqual(afterStaleReservation.rows, beforeStaleReservation.rows, "a stale OTP does not consume delivery capacity");

  const expiringLeaseChallenge = await customerAuth.requestCode(`lease-${randomUUID()}@example.test`, randomToken(), customerRequest);
  const expiringLeaseRow = await pool.query<{ delivery_outbox_id: string; recipient: string }>("select delivery_outbox_id,canonical_email as recipient from customer_auth_challenges where id=$1", [expiringLeaseChallenge.challengeId]);
  const expiringOutboxId = expiringLeaseRow.rows[0]!.delivery_outbox_id;
  await pool.query("update email_outbox set status='processing',attempt_count=1,claimed_until=clock_timestamp()+interval '60 seconds' where id=$1", [expiringOutboxId]);
  const leaseLock = await pool.connect();
  try {
    await leaseLock.query("begin");
    await leaseLock.query("select id from email_outbox where id=$1 for update", [expiringOutboxId]);
    const pendingExpiredLease = customerAuth.createOtpMessage(expiringLeaseChallenge.challengeId, expiringOutboxId, 1,
      expiringLeaseRow.rows[0]!.recipient, "orders@example.test", `customer-auth:${expiringLeaseChallenge.challengeId}`);
    await waitForLockWaiters(pool, 1, "from email_outbox where id=$1 for update");
    await leaseLock.query("update email_outbox set claimed_until=clock_timestamp()-interval '1 second' where id=$1", [expiringOutboxId]);
    await leaseLock.query("commit");
    assert.equal(await pendingExpiredLease, undefined, "an expired outbox lease is rejected after waiting on its row lock");
  } finally {
    await leaseLock.query("rollback").catch(() => undefined);
    leaseLock.release();
  }
  const shortLeaseChallenge = await customerAuth.requestCode(`short-lease-${randomUUID()}@example.test`, randomToken(), customerRequestForIp("127.0.0.7"));
  const shortLeaseRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string; delivery_outbox_id: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext,delivery_outbox_id from customer_auth_challenges where id=$1", [shortLeaseChallenge.challengeId]);
  const shortOutboxId = shortLeaseRow.rows[0]!.delivery_outbox_id;
  await pool.query("update email_outbox set status='processing',attempt_count=1,claimed_until=clock_timestamp()+interval '10 seconds' where id=$1", [shortOutboxId]);
  const capacityBeforeShortLease = await pool.query<{ scope: string; count: string }>("select scope,sum(request_count)::text as count from customer_auth_rate_limits where scope in ('delivery_15m','delivery_1d') group by scope order by scope");
  assert.ok(await customerAuth.createOtpMessage(shortLeaseChallenge.challengeId, shortOutboxId, 1,
    shortLeaseRow.rows[0]!.canonical_email, "orders@example.test", `customer-auth:${shortLeaseChallenge.challengeId}`),
    "a still-owned short lease is renewed immediately before reserving an OTP send");
  const renewedLease = await pool.query<{ seconds: number }>("select extract(epoch from claimed_until-clock_timestamp())::int as seconds from email_outbox where id=$1 and status='processing' and attempt_count=1", [shortOutboxId]);
  assert.ok((renewedLease.rows[0]?.seconds ?? 0) >= 35, "the renewed lease retains the provider timeout safety margin");
  const capacityAfterShortLease = await pool.query<{ scope: string; count: string }>("select scope,sum(request_count)::text as count from customer_auth_rate_limits where scope in ('delivery_15m','delivery_1d') group by scope order by scope");
  assert.deepEqual(capacityAfterShortLease.rows.map((row) => [row.scope, Number(row.count)]), capacityBeforeShortLease.rows.map((row) => [row.scope, Number(row.count) + 1]),
    "the refreshed current attempt consumes exactly one unit of shared delivery capacity");
  await pool.query("update customer_auth_challenges set expires_at=clock_timestamp()+interval '20 seconds' where id=$1", [shortLeaseChallenge.challengeId]);
  await pool.query("update email_outbox set claimed_until=clock_timestamp()+interval '60 seconds' where id=$1", [shortOutboxId]);
  const capacityBeforeExpiring = await pool.query<{ scope: string; count: string }>("select scope,sum(request_count)::text as count from customer_auth_rate_limits where scope in ('delivery_15m','delivery_1d') group by scope order by scope");
  assert.equal(await customerAuth.createOtpMessage(shortLeaseChallenge.challengeId, shortOutboxId, 1,
    shortLeaseRow.rows[0]!.canonical_email, "orders@example.test", `customer-auth:${shortLeaseChallenge.challengeId}`), undefined,
    "a lease renewal cannot make a challenge with less than the provider safety margin eligible");
  const capacityAfterExpiring = await pool.query<{ scope: string; count: string }>("select scope,sum(request_count)::text as count from customer_auth_rate_limits where scope in ('delivery_15m','delivery_1d') group by scope order by scope");
  assert.deepEqual(capacityAfterExpiring.rows, capacityBeforeExpiring.rows, "an expiring OTP does not consume additional provider capacity");
  assert.equal(await customerAuth.verifyCode(challengeResponse.challengeId, otp!, randomToken(), customerRequest), undefined,
    "a code cannot be verified from a different browser flow");
  const concurrentVerify = await Promise.all([
    customerAuth.verifyCode(challengeResponse.challengeId, otp!, customerFlow, customerRequest),
    customerAuth.verifyCode(challengeResponse.challengeId, otp!, customerFlow, customerRequest),
  ]);
  assert.equal(concurrentVerify.filter(Boolean).length, 1, "the challenge is consumed once under concurrent verification");
  assert.equal(await customerAuth.verifyCode(challengeResponse.challengeId, otp!, customerFlow, customerRequest), undefined, "a consumed OTP cannot be replayed");
  const independentDelivery = await pool.query<{ delivery_ciphertext: string | null }>("select delivery_ciphertext from customer_auth_challenges where id=$1", [independentChallenge.challengeId]);
  assert.ok(independentDelivery.rows[0]?.delivery_ciphertext, "verifying one browser flow preserves another flow's pending delivery material");
  const throttledEmail = `throttled-${randomUUID()}@example.test`;
  const throttledFlow = randomToken();
  const peerCustomerAuth = new CustomerAuthService(pool, customerEnv);
  await customerAuth.requestCode(throttledEmail, throttledFlow, customerRequest);
  await peerCustomerAuth.requestCode(throttledEmail.toLowerCase(), throttledFlow, customerRequest);
  await customerAuth.requestCode(throttledEmail.toUpperCase(), throttledFlow, customerRequest);
  await assert.rejects(customerAuth.requestCode(`Throttled-${throttledEmail.slice("throttled-".length)}`, throttledFlow, customerRequest), (error: unknown) => {
    if (!(error instanceof CustomerAuthRateLimitError)) return false;
    const response = error.getResponse();
    return typeof response === "object" && response !== null && "retryAfterSeconds" in response && Number((response as { retryAfterSeconds: unknown }).retryAfterSeconds) > 0;
  }, "email throttles expose a computed delay for the Retry-After header");

  const rotationLimitEmail = `rotation-limit-${randomUUID()}@example.test`;
  const rotationLimitAuths = [customerAuth, dualOldActiveAuth, dualKeyAuth];
  for (const service of [...rotationLimitAuths, retiredKeyAuth]) {
    const accepted = await service.requestCode(rotationLimitEmail, randomToken(), customerRequestForIp("127.0.0.4"));
    const acceptedOutbox = await pool.query<{ delivery_outbox_id: string }>("select delivery_outbox_id from customer_auth_challenges where id=$1", [accepted.challengeId]);
    await pool.query("delete from email_outbox where id=$1", [acceptedOutbox.rows[0]!.delivery_outbox_id]);
    await pool.query("delete from customer_auth_challenges where id=$1", [accepted.challengeId]);
  }
  await assert.rejects(retiredKeyAuth.requestCode(rotationLimitEmail, randomToken(), customerRequestForIp("127.0.0.4")),
    (error: unknown) => error instanceof CustomerAuthRateLimitError,
    "old-only, dual-key and new-only issuers share an email limit during a staged key rotation");
  const rotationLimitRows = await pool.query<{ id: string; delivery_outbox_id: string }>(
    "select id,delivery_outbox_id from customer_auth_challenges where canonical_email=$1", [rotationLimitEmail]);
  await pool.query("delete from email_outbox where id=any($1::uuid[])", [rotationLimitRows.rows.map((row) => row.delivery_outbox_id)]);
  await pool.query("delete from customer_auth_challenges where id=any($1::uuid[])", [rotationLimitRows.rows.map((row) => row.id)]);

  const concurrentLimitEmail = `concurrent-limit-${randomUUID()}@example.test`;
  const concurrentLimitFlow = randomToken();
  const concurrentLimitResults = await Promise.allSettled(Array.from({ length: 4 }, (_, index) =>
    (index % 2 ? dualKeyAuth : retiredKeyAuth).requestCode(concurrentLimitEmail, concurrentLimitFlow, customerRequestForIp("127.0.0.5"))));
  assert.equal(concurrentLimitResults.filter((result) => result.status === "fulfilled").length, 3,
    "concurrent services with overlapping active and previous HMAC keys admit only the shared PostgreSQL limit");
  assert.ok(concurrentLimitResults.filter((result) => result.status === "rejected")
    .every((result) => result.status === "rejected" && result.reason instanceof CustomerAuthRateLimitError));
  const concurrentLimitRows = await pool.query<{ id: string; delivery_outbox_id: string }>(
    "select id,delivery_outbox_id from customer_auth_challenges where canonical_email=$1", [concurrentLimitEmail]);
  await pool.query("delete from email_outbox where id=any($1::uuid[])", [concurrentLimitRows.rows.map((row) => row.delivery_outbox_id)]);
  await pool.query("delete from customer_auth_challenges where id=any($1::uuid[])", [concurrentLimitRows.rows.map((row) => row.id)]);

  const retryWindowEmail = `retry-window-${randomUUID()}@example.test`;
  const retryWindowSubject = retryWindowEmail.toLowerCase();
  const retryWindowHash = createHmac("sha256", Buffer.from(customerKeys.rate, "base64url"))
    .update(`auray-customer-rate-v1\0challenge_email_15m\0${retryWindowSubject}`, "utf8").digest("hex");
  await pool.query(`insert into customer_auth_rate_limits(scope,subject_key_hash,window_started_at,request_count)
    values ('challenge_email_15m',$1,date_trunc('minute',clock_timestamp())-interval '10 minutes',1),
           ('challenge_email_15m',$1,date_trunc('minute',clock_timestamp())-interval '8 minutes',2)`, [retryWindowHash]);
  let retryAfterSeconds = 0;
  await assert.rejects(customerAuth.requestCode(retryWindowEmail, randomToken(), customerRequestForIp("127.0.0.8")), (error: unknown) => {
    if (!(error instanceof CustomerAuthRateLimitError)) return false;
    const response = error.getResponse();
    if (typeof response !== "object" || response === null || !("retryAfterSeconds" in response)) return false;
    retryAfterSeconds = Number((response as { retryAfterSeconds: unknown }).retryAfterSeconds);
    return retryAfterSeconds > 0;
  });
  assert.ok(retryAfterSeconds >= 7 * 60,
    "Retry-After waits until the rolling window leaves room for the next request after the blocked request is counted");

  const knownMailboxResponse = await customerAuth.requestCode(customerEmail, randomToken(), customerRequest);
  const unknownMailboxResponse = await peerCustomerAuth.requestCode(`unverified-${randomUUID()}@example.test`, randomToken(), customerRequest);
  assert.deepEqual(Object.keys(knownMailboxResponse).sort(), Object.keys(unknownMailboxResponse).sort(), "known and unknown email addresses receive the same challenge response shape");
  assert.equal(knownMailboxResponse.accepted, unknownMailboxResponse.accepted);
  const enumerationChallengeIds = [knownMailboxResponse.challengeId, unknownMailboxResponse.challengeId];
  const enumerationOutboxIds = await pool.query<{ id: string }>("select delivery_outbox_id as id from customer_auth_challenges where id=any($1::uuid[])", [enumerationChallengeIds]);
  await pool.query("delete from email_outbox where id=any($1::uuid[])", [enumerationOutboxIds.rows.map((row) => row.id)]);
  await pool.query("delete from customer_auth_challenges where id=any($1::uuid[])", [enumerationChallengeIds]);

  const resendEmail = `resend-${randomUUID()}@example.test`;
  const resendFlow = randomToken();
  const firstResendChallenge = await customerAuth.requestCode(resendEmail, resendFlow, customerRequest);
  const firstResendRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext from customer_auth_challenges where id=$1", [firstResendChallenge.challengeId]);
  const firstResendOtp = decryptDeliveryMaterial(Buffer.from(customerKeys.delivery, "base64url"), firstResendChallenge.challengeId,
    firstResendRow.rows[0]!.flow_id_hash, firstResendRow.rows[0]!.canonical_email, firstResendRow.rows[0]!.delivery_ciphertext)!;
  await pool.query("update customer_auth_challenges set created_at=clock_timestamp()-interval '61 seconds',resend_after=clock_timestamp()-interval '1 second' where id=$1", [firstResendChallenge.challengeId]);
  const concurrentResends = await Promise.all([
    customerAuth.requestCode(resendEmail, resendFlow, customerRequest),
    peerCustomerAuth.requestCode(resendEmail, resendFlow, customerRequest),
  ]);
  assert.equal(concurrentResends[0]?.challengeId, concurrentResends[1]?.challengeId, "concurrent resends in one flow converge on one replacement challenge");
  assert.equal(await customerAuth.verifyCode(firstResendChallenge.challengeId, firstResendOtp, resendFlow, customerRequest), undefined,
    "a successful resend invalidates its predecessor code");
  const resendState = await pool.query<{ active: string; superseded: string }>(
    `select count(*) filter(where consumed_at is null and superseded_at is null and expires_at > clock_timestamp())::text as active,
            count(*) filter(where superseded_at is not null)::text as superseded
       from customer_auth_challenges where canonical_email=$1 and flow_id_hash=$2`, [resendEmail, createHash("sha256").update(resendFlow).digest("hex")]);
  assert.deepEqual(resendState.rows[0], { active: "1", superseded: "1" }, "same-flow resend serializes and supersedes only the previous challenge");
  const resendChallenges = await pool.query<{ id: string; delivery_outbox_id: string }>(
    "select id,delivery_outbox_id from customer_auth_challenges where canonical_email=$1 and flow_id_hash=$2", [resendEmail, createHash("sha256").update(resendFlow).digest("hex")]);
  await pool.query("delete from email_outbox where id=any($1::uuid[])", [resendChallenges.rows.map((row) => row.delivery_outbox_id)]);
  await pool.query("delete from customer_auth_challenges where id=any($1::uuid[])", [resendChallenges.rows.map((row) => row.id)]);

  const raceEmail = `resend-verify-race-${randomUUID()}@example.test`;
  const raceFlow = randomToken();
  const raceOriginal = await customerAuth.requestCode(raceEmail, raceFlow, customerRequestForIp("127.0.0.6"));
  const raceOriginalRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string; delivery_outbox_id: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext,delivery_outbox_id from customer_auth_challenges where id=$1", [raceOriginal.challengeId]);
  const raceOriginalOtp = decryptDeliveryMaterial(Buffer.from(customerKeys.delivery, "base64url"), raceOriginal.challengeId,
    raceOriginalRow.rows[0]!.flow_id_hash, raceOriginalRow.rows[0]!.canonical_email, raceOriginalRow.rows[0]!.delivery_ciphertext)!;
  await pool.query("update customer_auth_challenges set created_at=clock_timestamp()-interval '61 seconds',resend_after=clock_timestamp()-interval '1 second' where id=$1", [raceOriginal.challengeId]);
  const resendVerifyRace = await Promise.all([
    customerAuth.requestCode(raceEmail, raceFlow, customerRequestForIp("127.0.0.6")),
    customerAuth.verifyCode(raceOriginal.challengeId, raceOriginalOtp, raceFlow, customerRequestForIp("127.0.0.6")),
  ]);
  const raceVerifySession = resendVerifyRace[1];
  const raceState = await pool.query<{ active: string; consumed: string; superseded: string }>(
    `select count(*) filter(where consumed_at is null and superseded_at is null and expires_at > clock_timestamp())::text as active,
            count(*) filter(where consumed_at is not null)::text as consumed,
            count(*) filter(where superseded_at is not null)::text as superseded
       from customer_auth_challenges where canonical_email=$1 and flow_id_hash=$2`,
    [raceEmail, createHash("sha256").update(raceFlow).digest("hex")]);
  assert.ok(raceVerifySession || Number(raceState.rows[0]?.superseded) === 1,
    "resend and verification serialize so the prior code either authenticates first or is invalidated first");
  assert.equal(Number(raceState.rows[0]?.active), 1,
    "the concurrent request leaves one usable challenge, whether verification consumes first or resend supersedes first");
  assert.equal(Number(raceState.rows[0]?.consumed), raceVerifySession ? 1 : 0);
  const raceChallenges = await pool.query<{ id: string; delivery_outbox_id: string }>(
    "select id,delivery_outbox_id from customer_auth_challenges where canonical_email=$1 and flow_id_hash=$2",
    [raceEmail, createHash("sha256").update(raceFlow).digest("hex")]);
  await pool.query("delete from email_outbox where id=any($1::uuid[])", [raceChallenges.rows.map((row) => row.delivery_outbox_id)]);
  await pool.query("delete from customer_auth_challenges where id=any($1::uuid[])", [raceChallenges.rows.map((row) => row.id)]);
  if (raceVerifySession) {
    await customerAuth.logout(raceVerifySession.sessionBearer, raceVerifySession.csrfToken, customerRequest);
    await pool.query("delete from customer_sessions where identity_id=(select id from customer_identities where canonical_email=$1)", [raceEmail]);
    await pool.query("delete from customer_identities where canonical_email=$1", [raceEmail]);
  }

  const expiredEmail = `expired-${randomUUID()}@example.test`;
  const expiredFlow = randomToken();
  const expiredChallenge = await customerAuth.requestCode(expiredEmail, expiredFlow, customerRequest);
  const expiredRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string; delivery_outbox_id: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext,delivery_outbox_id from customer_auth_challenges where id=$1", [expiredChallenge.challengeId]);
  const expiredOtp = decryptDeliveryMaterial(Buffer.from(customerKeys.delivery, "base64url"), expiredChallenge.challengeId,
    expiredRow.rows[0]!.flow_id_hash, expiredRow.rows[0]!.canonical_email, expiredRow.rows[0]!.delivery_ciphertext)!;
  await pool.query("update customer_auth_challenges set created_at=clock_timestamp()-interval '6 minutes',expires_at=clock_timestamp()-interval '1 second' where id=$1", [expiredChallenge.challengeId]);
  assert.equal(await customerAuth.verifyCode(expiredChallenge.challengeId, expiredOtp, expiredFlow, customerRequest), undefined, "an expired OTP cannot verify or create a session");
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_identities where canonical_email=$1", [expiredEmail])).rows[0]!.count), 0);
  await pool.query("delete from email_outbox where id=$1", [expiredRow.rows[0]!.delivery_outbox_id]);
  await pool.query("delete from customer_auth_challenges where id=$1", [expiredChallenge.challengeId]);
  const verifiedSession = concurrentVerify.find(Boolean)!;
  const attackerChosenSessionBearer = randomToken();
  assert.notEqual(verifiedSession.sessionBearer, attackerChosenSessionBearer,
    "successful verification always creates a fresh server-generated bearer instead of accepting an attacker-selected value");
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_sessions where token_hash=$1", [createHash("sha256").update(attackerChosenSessionBearer).digest("hex")])).rows[0]!.count), 0,
    "an attacker-selected bearer is never adopted as the authenticated session");
  const sessionState = await customerAuth.currentSession(verifiedSession.sessionBearer, customerRequest);
  assert.equal(sessionState.email, customerEmail);

  const sessionTokenHash = createHash("sha256").update(verifiedSession.sessionBearer).digest("hex");
  const assertExpiryAfterSessionLockWait = async (expiry: "idle_expires_at" | "absolute_expires_at"): Promise<void> => {
    const setExpiry = expiry === "idle_expires_at"
      ? "update customer_sessions set idle_expires_at=clock_timestamp()+interval '700 milliseconds' where token_hash=$1"
      : "with deadline as (select clock_timestamp()+interval '700 milliseconds' as at) update customer_sessions set idle_expires_at=deadline.at,absolute_expires_at=deadline.at from deadline where token_hash=$1";
    await pool.query(setExpiry, [sessionTokenHash]);
    const locker = await pool.connect();
    try {
      await locker.query("begin");
      await locker.query("select id from customer_sessions where token_hash=$1 for update", [sessionTokenHash]);
      const pendingCheck = customerAuth.currentSession(verifiedSession.sessionBearer, customerRequest);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await locker.query("commit");
      await assert.rejects(pendingCheck, (error: unknown) => error instanceof CustomerAuthSessionError,
        `session lookup waiting beyond ${expiry} must reject using live database time`);
    } finally {
      await locker.query("rollback").catch(() => undefined);
      locker.release();
    }
  };
  await assertExpiryAfterSessionLockWait("idle_expires_at");
  await assertExpiryAfterSessionLockWait("absolute_expires_at");
  await pool.query("update customer_sessions set idle_expires_at=clock_timestamp()+interval '30 minutes',absolute_expires_at=clock_timestamp()+interval '24 hours' where token_hash=$1", [sessionTokenHash]);
  customerEnv.CUSTOMER_ORDER_ACCESS_ENABLED = "true";
  const accessPolicy = (await pool.query<{ id: string }>(
    "insert into policy_versions(version_number,content,content_sha256) values($1,'COD-499 access test policy',$2) returning id",
    [1_900_000_000 + Number.parseInt(randomUUID().slice(0, 6), 16), createHash("sha256").update(randomUUID()).digest("hex")],
  )).rows[0]!.id;
  const createAccessOrder = async (email: string, label: string) => {
    const checkout = (await pool.query<{ id: string }>(
      "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'ordered',$2,2500) returning id",
      [`cod499:${label}:${randomUUID()}`, accessPolicy],
    )).rows[0]!.id;
    const reference = `A-${randomUUID()}`;
    const order = (await pool.query<{ id: string }>(
      `insert into orders(checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
          product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
       values($1,$2,'Access test buyer',$3,'+2348000000000','{"city":"Lagos","state":"Lagos","country":"NG"}'::jsonb,
          2500,$4,'COD-499 access test policy',clock_timestamp()) returning id`,
      [checkout, reference, email, accessPolicy],
    )).rows[0]!.id;
    return { id: order, reference };
  };
  const addGuestProof = async (orderId: string) => {
    const raw = randomToken();
    const proof = (await pool.query<{ id: string }>(
      "insert into guest_order_tokens(order_id,token_hash) values($1,$2) returning id",
      [orderId, createHash("sha256").update(raw).digest("hex")],
    )).rows[0]!.id;
    return { raw, id: proof };
  };
  const grantCheckout = async (orderId: string, email: string, session = verifiedSession) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const granted = await customerAuth.grantVerifiedCheckout(client, session.sessionBearer, orderId, email, {
        headers: { "x-customer-bff-key-id": "current", "x-customer-bff-key": customerKeys.bff },
      });
      await client.query("commit");
      return granted;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  };
  const claimedOrder = await createAccessOrder(customerEmail, "claimed");
  const claimedProof = await addGuestProof(claimedOrder.id);
  const snapshotCategory = (await pool.query<{ id: string }>(
    "insert into product_categories(slug,name) values($1,'Customer portal test') returning id",
    [`cod500-portal-${randomUUID()}`],
  )).rows[0]!.id;
  for (let index = 1; index <= 4; index += 1) {
    const product = (await pool.query<{ id: string }>(
      "insert into products(category_id,slug,name,status) values($1,$2,$3,'published') returning id",
      [snapshotCategory, `cod500-portal-${randomUUID()}`, `Catalogue product ${index}`],
    )).rows[0]!.id;
    const variant = (await pool.query<{ id: string }>(
      "insert into product_variants(product_id,sku,size,color,price_kobo) values($1,$2,'M','Black',625) returning id",
      [product, `COD500-${randomUUID()}`],
    )).rows[0]!.id;
    const snapshotName = `Purchased item ${index}`;
    await pool.query(
      `insert into order_items(order_id,product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,
          unit_price_kobo,quantity,line_total_kobo)
       values($1,$2,$3,$4,$5,'M','Black',625,1,625)`,
      [claimedOrder.id, product, variant, snapshotName, `SNAP-${index}-${randomUUID()}`],
    );
    await pool.query("update products set name=$2 where id=$1", [product, `Renamed catalogue product ${index}`]);
  }
  const duplicateBearer = randomToken();
  const duplicateCsrf = randomToken();
  await pool.query(
    `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
     values((select id from customer_identities where canonical_email=$1),$2,$3,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '24 hours',clock_timestamp()+interval '30 days')`,
    [customerEmail, createHash("sha256").update(duplicateBearer).digest("hex"), createHash("sha256").update(duplicateCsrf).digest("hex")],
  );
  const duplicateClaimLocker = await pool.connect();
  try {
    await duplicateClaimLocker.query("begin");
    await duplicateClaimLocker.query("select id from orders where id=$1 for update", [claimedOrder.id]);
    const duplicateClaims = Promise.all([
      customerAuth.claimOrder(claimedOrder.reference, verifiedSession.sessionBearer, verifiedSession.csrfToken, claimedProof.raw, customerRequest),
      customerAuth.claimOrder(claimedOrder.reference, duplicateBearer, duplicateCsrf, claimedProof.raw, customerRequestForIp("127.0.0.12")),
    ]);
    await waitForLockWaiters(pool, 2, "from orders where order_reference=$1 for update");
    await duplicateClaimLocker.query("commit");
    await duplicateClaims;
  } finally {
    await duplicateClaimLocker.query("rollback").catch(() => undefined);
    duplicateClaimLocker.release();
  }
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_order_access where order_id=$1 and revoked_at is null", [claimedOrder.id])).rows[0]!.count), 1,
    "a repeated valid guest claim retains one active grant");
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_type='customer_order_access' and action='customer_order_access.granted' and entity_id=(select id::text from customer_order_access where order_id=$1)", [claimedOrder.id])).rows[0]!.count), 1,
    "guest claim grant creation is audited exactly once");

  const mixedCaseEmail = `Ada.Customer${randomUUID()}@EXAMPLE.TEST`;
  const mixedCaseIdentity = (await pool.query<{ id: string }>(
    "insert into customer_identities(canonical_email,verified_at) values($1,clock_timestamp()) returning id",
    [canonicalCustomerEmail(mixedCaseEmail)],
  )).rows[0]!.id;
  const mixedCaseBearer = randomToken();
  const mixedCaseCsrf = randomToken();
  await pool.query(
    `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
     values($1,$2,$3,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '24 hours',clock_timestamp()+interval '30 days')`,
    [mixedCaseIdentity, createHash("sha256").update(mixedCaseBearer).digest("hex"), createHash("sha256").update(mixedCaseCsrf).digest("hex")],
  );
  const mixedCaseOrder = await createAccessOrder(mixedCaseEmail, "mixed-case-claim");
  const mixedCaseProof = await addGuestProof(mixedCaseOrder.id);
  await customerAuth.claimOrder(mixedCaseOrder.reference, mixedCaseBearer, mixedCaseCsrf, mixedCaseProof.raw, customerRequestForIp("127.0.0.13"));
  assert.equal((await customerAuth.getCustomerOrder(mixedCaseOrder.reference, mixedCaseBearer, customerRequest)).reference, mixedCaseOrder.reference,
    "checkout snapshot and verified identity compare with preserved local-part casing and normalized domain");
  assert.equal((await pool.query("select customer_email from orders where id=$1", [mixedCaseOrder.id])).rows[0]?.customer_email, mixedCaseEmail,
    "claiming an order leaves the immutable checkout email snapshot unchanged");

  const checkoutOrder = await createAccessOrder(customerEmail, "verified-checkout");
  const checkoutAssociation = await Promise.all([
    grantCheckout(checkoutOrder.id, `${customerEmail.split("@")[0]}@EXAMPLE.TEST`),
    grantCheckout(checkoutOrder.id, customerEmail),
  ]);
  assert.deepEqual(checkoutAssociation, [true, true], "concurrent authenticated checkouts associate safely when canonical emails match");
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_order_access where order_id=$1 and revoked_at is null and grant_source='verified_checkout'", [checkoutOrder.id])).rows[0]!.count), 1,
    "verified checkout retries cannot create duplicate active grants");
  const mismatchOrder = await createAccessOrder(customerEmail, "email-mismatch");
  assert.equal(await grantCheckout(mismatchOrder.id, `different-${randomUUID()}@example.test`), false,
    "a verified session cannot attach an order whose immutable checkout email differs");
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_order_access where order_id=$1", [mismatchOrder.id])).rows[0]!.count), 0);

  const inaccessibleOrder = await createAccessOrder(customerEmail, "historical-email-only");
  await assert.rejects(customerAuth.getCustomerOrder(inaccessibleOrder.reference, verifiedSession.sessionBearer, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "historical email equality alone does not authorize an order read");
  const listPageOne = await customerAuth.listCustomerOrders(verifiedSession.sessionBearer, undefined, "1", customerRequest);
  assert.equal(listPageOne.items.length, 1);
  assert.ok(listPageOne.nextCursor, "bounded customer pagination emits a continuation cursor when more grants exist");
  const listPageTwo = await customerAuth.listCustomerOrders(verifiedSession.sessionBearer, listPageOne.nextCursor, "1", customerRequest);
  assert.equal(listPageTwo.items.length, 1);
  assert.notEqual(listPageOne.items[0]?.reference, listPageTwo.items[0]?.reference, "keyset pagination advances deterministically");

  const listRevocationOrder = await createAccessOrder(customerEmail, "list-revocation-race");
  await grantCheckout(listRevocationOrder.id, customerEmail);
  const listRevoker = await pool.connect();
  let pendingRevocationRead: Promise<{ items: Array<{ reference: string }> }> | undefined;
  try {
    await listRevoker.query("begin");
    await listRevoker.query("update customer_order_access set revoked_at=clock_timestamp() where order_id=$1 and revoked_at is null", [listRevocationOrder.id]);
    pendingRevocationRead = customerAuth.listCustomerOrders(verifiedSession.sessionBearer, undefined, "50", customerRequest);
    await waitForLockWaiters(pool, 1, "from customer_order_access a join orders o");
    await listRevoker.query("commit");
    const authorizedPage = await pendingRevocationRead;
    assert.equal(authorizedPage.items.some((item) => item.reference === listRevocationOrder.reference), false,
      "a revocation that commits first removes the order from the in-flight authorized page");
  } finally {
    await listRevoker.query("rollback").catch(() => undefined);
    listRevoker.release();
  }

  const detailRevocationOrder = await createAccessOrder(customerEmail, "detail-revocation-race");
  await grantCheckout(detailRevocationOrder.id, customerEmail);
  const detailRevoker = await pool.connect();
  let pendingRevocationDetail: Promise<unknown> | undefined;
  try {
    await detailRevoker.query("begin");
    await detailRevoker.query("update customer_order_access set revoked_at=clock_timestamp() where order_id=$1 and revoked_at is null", [detailRevocationOrder.id]);
    pendingRevocationDetail = customerAuth.getCustomerOrder(detailRevocationOrder.reference, verifiedSession.sessionBearer, customerRequest);
    await waitForLockWaiters(pool, 1, "for share of a");
    await detailRevoker.query("commit");
    await assert.rejects(pendingRevocationDetail, (error: unknown) => error instanceof CustomerAuthSessionError,
      "detail lookup rechecks the exact active grant after waiting for a concurrent revocation");
  } finally {
    await detailRevoker.query("rollback").catch(() => undefined);
    detailRevoker.release();
  }

  const customerDetail = await customerAuth.getCustomerOrder(claimedOrder.reference, verifiedSession.sessionBearer, customerRequest);
  assert.equal(customerDetail.reference, claimedOrder.reference);
  assert.equal(customerDetail.productTotal.amountKobo, "2500");
  assert.equal(customerDetail.productPayment.status, "pending");
  assert.equal("customerId" in customerDetail, false, "customer detail omits internal profile identifiers");

  const confirmedPayment = (await pool.query<{ id: string }>(
    "insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,order_currency) values($1,$2,'bachs','created',2500,'NGN') returning id",
    [claimedOrder.id, `customer-confirmed-${randomUUID()}`],
  )).rows[0]!.id;
  const confirmedCharge = `customer-paid-${randomUUID()}`;
  const confirmedSession = `customer-session-${randomUUID()}`;
  await pool.query(
    `update payment_attempts set provider='bachs',status='succeeded',amount_kobo=2500,order_currency='NGN',provider_amount='25.00',
       provider_amount_paid='25.00',provider_currency='NGN',provider_amount_unit='decimal_major',provider_fee_amount='0.00',
       provider_fee_currency='NGN',provider_fee_paid_by='merchant',provider_merchant_bears_cost=true,provider_reference=$2,
       provider_session_id=$3,confirmed_at=clock_timestamp() where id=$1`, [confirmedPayment, confirmedCharge, confirmedSession]);
  await pool.query(
    `insert into payment_events(payment_attempt_id,event_type,previous_status,next_status,details)
     values($1,'provider_reconciled_success','created','succeeded',$2::jsonb)`,
    [confirmedPayment, JSON.stringify({ checkoutId: confirmedSession, chargeId: confirmedCharge, baseAmount: "25.00", amountPaid: "25.00", feeAmount: "0.00", feeCurrency: "NGN" })],
  );
  await pool.query(
    `insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,order_currency,provider_amount,provider_currency,provider_amount_unit)
     values($1,$2,'bachs','failed',2500,'NGN','25.00','NGN','decimal_major')`, [claimedOrder.id, `later-failed-${randomUUID()}`]);
  assert.equal((await pool.query(`select 1 from (${financialFactsSql}) fact where fact."orderId"=$1 and fact."factType"='capture'`, [claimedOrder.id])).rowCount, 1,
    "the reconciled fixture must satisfy shared canonical capture eligibility");
  assert.equal((await customerAuth.getCustomerOrder(claimedOrder.reference, verifiedSession.sessionBearer, customerRequest)).productPayment.status, "paid",
    "a later unsuccessful payment attempt cannot mask a reconciled capture");
  const capturedDetail = await customerAuth.getCustomerOrder(claimedOrder.reference, verifiedSession.sessionBearer, customerRequest);
  assert.equal(capturedDetail.deliveryEstimate, "Lagos: 4–5 working days",
    "detail only exposes the authoritative estimate after a reconciled payment capture");
  const snapshotRows = (await pool.query<{ product_name_snapshot: string }>(
    "select product_name_snapshot from order_items where order_id=$1 order by id limit 3", [claimedOrder.id],
  )).rows.map((row) => row.product_name_snapshot);
  const customerList = await customerAuth.listCustomerOrders(verifiedSession.sessionBearer, undefined, "50", customerRequest);
  const capturedSummary = customerList.items.find((item) => item.reference === claimedOrder.reference)!;
  assert.equal(capturedSummary.productPayment.status, "paid",
    "customer order list uses the same authoritative capture projection as detail");
  assert.equal(capturedSummary.itemCount, 4, "history reports the total number of immutable order lines");
  assert.deepEqual(capturedSummary.productSummary, snapshotRows.map((name) => ({ name, quantity: 1 })),
    "history uses at most three purchase snapshots even after catalogue names change");
  assert.equal(capturedSummary.deliveryEstimate, "Lagos: 4–5 working days",
    "history uses the same authoritative payment-gated estimate as detail");

  const unsupportedSuccessOrder = await createAccessOrder(customerEmail, "unreconciled-success");
  await grantCheckout(unsupportedSuccessOrder.id, customerEmail);
  const unsupportedPayment = (await pool.query<{ id: string }>(
    "insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,order_currency) values($1,$2,'bachs','created',2500,'NGN') returning id",
    [unsupportedSuccessOrder.id, `customer-unreconciled-${randomUUID()}`],
  )).rows[0]!.id;
  await pool.query(
    `update payment_attempts set provider='bachs',status='succeeded',amount_kobo=2500,order_currency='NGN',provider_amount='25.00',
       provider_amount_paid='25.00',provider_currency='NGN',provider_amount_unit='decimal_major',provider_fee_amount='0.00',
       provider_fee_currency='NGN',provider_fee_paid_by='merchant',provider_merchant_bears_cost=true,provider_reference=$2,
       provider_session_id=$3,confirmed_at=clock_timestamp() where id=$1`,
    [unsupportedPayment, `customer-unreconciled-${randomUUID()}`, `customer-session-${randomUUID()}`]);
  assert.equal((await customerAuth.getCustomerOrder(unsupportedSuccessOrder.reference, verifiedSession.sessionBearer, customerRequest)).productPayment.status, "on_hold",
    "a succeeded status without canonical reconciliation evidence remains under review");
  assert.equal((await customerAuth.getCustomerOrder(unsupportedSuccessOrder.reference, verifiedSession.sessionBearer, customerRequest)).deliveryEstimate, null,
    "an unconfirmed payment cannot expose a destination delivery estimate");
  await pool.query("update payment_attempts set status='underpaid',provider_amount_paid='10.00' where id=$1", [unsupportedPayment]);
  assert.equal((await customerAuth.getCustomerOrder(unsupportedSuccessOrder.reference, verifiedSession.sessionBearer, customerRequest)).productPayment.status, "underpaid",
    "underpayment review state takes precedence over an unsupported success");
  await pool.query("update payment_attempts set status='on_hold' where id=$1", [unsupportedPayment]);
  assert.equal((await customerAuth.getCustomerOrder(unsupportedSuccessOrder.reference, verifiedSession.sessionBearer, customerRequest)).productPayment.status, "on_hold",
    "reconciliation hold state remains visible in the customer projection");
  const laterFailedAttempt = (await pool.query<{ id: string }>(
    "select id from payment_attempts where order_id=$1 and idempotency_key like 'later-failed-%'", [claimedOrder.id],
  )).rows[0]!.id;
  await pool.query("update payment_attempts set status='disputed' where id=$1", [laterFailedAttempt]);
  assert.equal((await customerAuth.getCustomerOrder(claimedOrder.reference, verifiedSession.sessionBearer, customerRequest)).productPayment.status, "disputed",
    "an unresolved dispute suppresses a capture in the shared financial facts");

  const otherEmail = `other-${randomUUID()}@example.test`;
  const otherIdentity = (await pool.query<{ id: string }>("insert into customer_identities(canonical_email,verified_at) values($1,clock_timestamp()) returning id", [otherEmail])).rows[0]!.id;
  const otherBearer = randomToken();
  const otherCsrf = randomToken();
  await pool.query(
    `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
     values($1,$2,$3,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '24 hours',clock_timestamp()+interval '30 days')`,
    [otherIdentity, createHash("sha256").update(otherBearer).digest("hex"), createHash("sha256").update(otherCsrf).digest("hex")],
  );
  assert.deepEqual((await customerAuth.listCustomerOrders(otherBearer, undefined, "20", customerRequest)).items, [],
    "a separately authenticated identity sees only its explicitly granted orders");
  await assert.rejects(customerAuth.listCustomerOrders(otherBearer, listPageOne.nextCursor, "20", customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "a cursor signed for one identity cannot be reused by another identity");
  await assert.rejects(customerAuth.getCustomerOrder(claimedOrder.reference, otherBearer, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "a guessed order reference is not enough to read another identity's order");
  await assert.rejects(customerAuth.claimOrder(claimedOrder.reference, otherBearer, otherCsrf, claimedProof.raw, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "email mismatch and conflicting ownership return the same generic claim failure");
  await assert.rejects(customerAuth.getCustomerOrder("NOT-AN-ORDER", otherBearer, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "malformed and nonexistent references use the same service failure");

  const cursorTamper = `${listPageOne.nextCursor!.slice(0, -1)}${listPageOne.nextCursor!.endsWith("a") ? "b" : "a"}`;
  await assert.rejects(customerAuth.listCustomerOrders(verifiedSession.sessionBearer, cursorTamper, "1", customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "tampered pagination cursors fail closed");
  await assert.rejects(customerAuth.listCustomerOrders(verifiedSession.sessionBearer, undefined, "51", customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "customer order queries enforce the maximum page size");

  const crossOrder = await createAccessOrder(customerEmail, "cross-order-proof");
  const crossOrderProof = await addGuestProof(crossOrder.id);
  await assert.rejects(customerAuth.claimOrder(crossOrder.reference, verifiedSession.sessionBearer, verifiedSession.csrfToken, claimedProof.raw, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "a guest receipt credential for one order cannot claim another order");
  const expiredOrder = await createAccessOrder(customerEmail, "expired-proof");
  const expiredProof = await addGuestProof(expiredOrder.id);
  const expiredAt = new Date(Date.now() - 1_000);
  await pool.query("update guest_order_tokens set issued_at=$2,expires_at=$3 where id=$1", [expiredProof.id, new Date(expiredAt.getTime() - 90 * 24 * 60 * 60 * 1000), expiredAt]);
  await assert.rejects(customerAuth.claimOrder(expiredOrder.reference, verifiedSession.sessionBearer, verifiedSession.csrfToken, expiredProof.raw, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "expired guest receipt credentials cannot create grants");
  await pool.query("update guest_order_tokens set revoked_at=clock_timestamp() where id=$1", [crossOrderProof.id]);
  await assert.rejects(customerAuth.claimOrder(crossOrder.reference, verifiedSession.sessionBearer, verifiedSession.csrfToken, crossOrderProof.raw, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "revoked guest receipt credentials cannot create grants");
  assert.ok(Number((await pool.query("select count(*)::int as count from customer_auth_rate_limits where scope='claim_ip_15m'")).rows[0]!.count) > 0,
    "denied claim attempts still consume the committed shared claim abuse limit");

  const limitedIp = "127.0.0.99";
  const limitedRequest = customerRequestForIp(limitedIp);
  const limitedSubject = createHmac("sha256", Buffer.from(customerKeys.rate, "base64url")).update(`auray-customer-rate-v1\0claim_ip_15m\0${limitedIp}`).digest("hex");
  await pool.query(
    `insert into customer_auth_rate_limits(scope,subject_key_hash,window_started_at,request_count)
     values ('claim_ip_15m',$1,date_trunc('minute',statement_timestamp())-interval '1 minute',5),
            ('claim_ip_15m',$1,date_trunc('minute',statement_timestamp()),5)`,
    [limitedSubject],
  );
  await assert.rejects(customerAuth.claimOrder("AUR-MISSING-RATE", verifiedSession.sessionBearer, verifiedSession.csrfToken, claimedProof.raw, limitedRequest),
    (error: unknown) => error instanceof CustomerAuthRateLimitError && error.getStatus() === 429,
    "the eleventh claim across two minute buckets returns its distinct 429 after the transaction commits");
  const buckets = await pool.query<{ bucketCount: number; totalRequests: number }>(
    `select count(*)::int as "bucketCount",coalesce(sum(request_count),0)::int as "totalRequests"
       from customer_auth_rate_limits where scope='claim_ip_15m' and subject_key_hash=$1`, [limitedSubject]);
  assert.ok((buckets.rows[0]?.bucketCount ?? 0) >= 2,
    "the fixture spans distinct minute buckets; a claim just after the next boundary may add a third bucket");
  assert.equal(buckets.rows[0]?.totalRequests, 11,
    "the exhausted claim counter remains committed across minute buckets when the API raises 429");

  const conflictEmail = `ownership-${randomUUID()}@example.test`;
  const conflictOrder = await createAccessOrder(conflictEmail, "existing-owner-conflict");
  const conflictProof = await addGuestProof(conflictOrder.id);
  const formerIdentityEmail = `former-${randomUUID()}@example.test`;
  const formerIdentity = (await pool.query<{ id: string }>("insert into customer_identities(canonical_email,verified_at) values($1,clock_timestamp()) returning id", [conflictEmail])).rows[0]!.id;
  await pool.query("update customer_identities set canonical_email=$2 where id=$1", [formerIdentity, formerIdentityEmail]);
  const reacquiredIdentity = (await pool.query<{ id: string }>("insert into customer_identities(canonical_email,verified_at) values($1,clock_timestamp()) returning id", [conflictEmail])).rows[0]!.id;
  const reacquiredBearer = randomToken();
  const reacquiredCsrf = randomToken();
  await pool.query(
    `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
     values($1,$2,$3,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '24 hours',clock_timestamp()+interval '30 days')`,
    [reacquiredIdentity, createHash("sha256").update(reacquiredBearer).digest("hex"), createHash("sha256").update(reacquiredCsrf).digest("hex")],
  );
  const competingGrant = await pool.connect();
  try {
    await competingGrant.query("begin");
    await competingGrant.query(
      `insert into customer_order_access(identity_id,order_id,grant_source,source_guest_token_id) values($1,$2,'guest_claim',$3)`,
      [formerIdentity, conflictOrder.id, conflictProof.id],
    );
    const pendingConflict = customerAuth.claimOrder(conflictOrder.reference, reacquiredBearer, reacquiredCsrf, conflictProof.raw, customerRequest);
    await waitForLockWaiters(pool, 1, "from orders where order_reference=$1 for update");
    await competingGrant.query(
      `insert into audit_events(action,entity_type,entity_id,details) values('customer_order_access.granted','customer_order_access',
        (select id::text from customer_order_access where order_id=$1),jsonb_build_object('grantSource','guest_claim'))`, [conflictOrder.id],
    );
    await competingGrant.query("commit");
    await assert.rejects(pendingConflict, (error: unknown) => error instanceof CustomerAuthSessionError,
      "a claim waiting behind an uncommitted competing grant observes the committed owner and is denied");
  } finally {
    await competingGrant.query("rollback").catch(() => undefined);
    competingGrant.release();
  }
  assert.equal((await pool.query("select identity_id from customer_order_access where order_id=$1 and revoked_at is null", [conflictOrder.id])).rows[0]!.identity_id, formerIdentity,
    "a conflicting claim never transfers or replaces ownership");

  const expiryWaitOrder = await createAccessOrder(customerEmail, "claim-session-expiry-wait");
  const expiryWaitProof = await addGuestProof(expiryWaitOrder.id);
  const shortBearer = randomToken();
  const shortCsrf = randomToken();
  const shortExpires = new Date(Date.now() + 700);
  await pool.query(
    `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
     values((select id from customer_identities where canonical_email=$1),$2,$3,$4::timestamptz,$4::timestamptz,$4::timestamptz+interval '30 days')`,
    [customerEmail, createHash("sha256").update(shortBearer).digest("hex"), createHash("sha256").update(shortCsrf).digest("hex"), shortExpires],
  );
  const orderLocker = await pool.connect();
  try {
    await orderLocker.query("begin");
    await orderLocker.query("select id from orders where id=$1 for update", [expiryWaitOrder.id]);
    const pendingClaim = customerAuth.claimOrder(expiryWaitOrder.reference, shortBearer, shortCsrf, expiryWaitProof.raw, customerRequest);
    await waitForLockWaiters(pool, 1, "from orders where order_reference=$1 for update");
    await new Promise((resolveWait) => setTimeout(resolveWait, 850));
    await orderLocker.query("commit");
    await assert.rejects(pendingClaim, (error: unknown) => error instanceof CustomerAuthSessionError,
      "claim rechecks absolute session expiry after waiting on the order lock");
  } finally {
    await orderLocker.query("rollback").catch(() => undefined);
    orderLocker.release();
  }

  const readExpiryBearer = randomToken();
  await pool.query(
    `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
     values((select id from customer_identities where canonical_email=$1),$2,$3,clock_timestamp()+interval '700 milliseconds',clock_timestamp()+interval '700 milliseconds',clock_timestamp()+interval '30 days')`,
    [customerEmail, createHash("sha256").update(readExpiryBearer).digest("hex"), createHash("sha256").update(randomToken()).digest("hex")],
  );
  const readExpiryLocker = await pool.connect();
  try {
    await readExpiryLocker.query("begin");
    await readExpiryLocker.query("select id from customer_sessions where token_hash=$1 for update", [createHash("sha256").update(readExpiryBearer).digest("hex")]);
    const pendingRead = customerAuth.listCustomerOrders(readExpiryBearer, undefined, "20", customerRequest);
    await waitForLockWaiters(pool, 1, "from customer_sessions s join customer_identities i");
    await new Promise((resolveWait) => setTimeout(resolveWait, 850));
    await readExpiryLocker.query("commit");
    await assert.rejects(pendingRead, (error: unknown) => error instanceof CustomerAuthSessionError,
      "customer order reads reject a session that expires while waiting for its authorization lock");
  } finally {
    await readExpiryLocker.query("rollback").catch(() => undefined);
    readExpiryLocker.release();
  }

  const revokedReadBearer = randomToken();
  const revokedReadHash = createHash("sha256").update(revokedReadBearer).digest("hex");
  await pool.query(
    `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
     values((select id from customer_identities where canonical_email=$1),$2,$3,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '24 hours',clock_timestamp()+interval '30 days')`,
    [customerEmail, revokedReadHash, createHash("sha256").update(randomToken()).digest("hex")],
  );
  const revocationLocker = await pool.connect();
  try {
    await revocationLocker.query("begin");
    await revocationLocker.query("update customer_sessions set revoked_at=clock_timestamp() where token_hash=$1", [revokedReadHash]);
    const pendingRead = customerAuth.getCustomerOrder(checkoutOrder.reference, revokedReadBearer, customerRequest);
    await waitForLockWaiters(pool, 1, "from customer_sessions s join customer_identities i");
    await revocationLocker.query("commit");
    await assert.rejects(pendingRead, (error: unknown) => error instanceof CustomerAuthSessionError,
      "a revocation committed before the read authorization boundary denies the read");
  } finally {
    await revocationLocker.query("rollback").catch(() => undefined);
    revocationLocker.release();
  }

  const proofExpiryOrder = await createAccessOrder(customerEmail, "claim-proof-expiry-wait");
  const proofExpiry = await addGuestProof(proofExpiryOrder.id);
  const proofLocker = await pool.connect();
  try {
    const tokenExpires = new Date(Date.now() + 700);
    const tokenIssued = new Date(tokenExpires.getTime() - 90 * 24 * 60 * 60 * 1000);
    await proofLocker.query("begin");
    await proofLocker.query("update guest_order_tokens set issued_at=$2,expires_at=$3 where id=$1", [proofExpiry.id, tokenIssued, tokenExpires]);
    const pendingClaim = customerAuth.claimOrder(proofExpiryOrder.reference, verifiedSession.sessionBearer, verifiedSession.csrfToken, proofExpiry.raw, customerRequest);
    await waitForLockWaiters(pool, 1, "from guest_order_tokens where order_id=$1 and token_hash=$2");
    await new Promise((resolveWait) => setTimeout(resolveWait, 850));
    await proofLocker.query("commit");
    await assert.rejects(pendingClaim, (error: unknown) => error instanceof CustomerAuthSessionError,
      "claim rechecks receipt expiry after waiting on its token lock");
  } finally {
    await proofLocker.query("rollback").catch(() => undefined);
    proofLocker.release();
  }

  await pool.query("drop trigger if exists auray_test_reject_access_grant_audit on audit_events");
  await pool.query("drop function if exists auray_test_reject_access_grant_audit()");
  await pool.query(`create function auray_test_reject_access_grant_audit() returns trigger language plpgsql as $$
    begin if new.action='customer_order_access.granted' then raise exception 'injected grant audit failure'; end if; return new; end $$`);
  await pool.query("create trigger auray_test_reject_access_grant_audit before insert on audit_events for each row execute function auray_test_reject_access_grant_audit()");
  const rollbackReference = `A-${randomUUID()}`;
  const rollbackCheckoutKey = `cod499:rollback:${randomUUID()}`;
  const rollbackClient = await pool.connect();
  try {
    await rollbackClient.query("begin");
    const rollbackCheckout = (await rollbackClient.query<{ id: string }>(
      "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'ordered',$2,2500) returning id",
      [rollbackCheckoutKey, accessPolicy],
    )).rows[0]!.id;
    const rollbackOrder = (await rollbackClient.query<{ id: string }>(
      `insert into orders(checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
          product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
       values($1,$2,'Rollback buyer',$3,'+2348000000000','{}'::jsonb,2500,$4,'COD-499 access test policy',clock_timestamp()) returning id`,
      [rollbackCheckout, rollbackReference, customerEmail, accessPolicy],
    )).rows[0]!.id;
    await assert.rejects(customerAuth.grantVerifiedCheckout(rollbackClient, verifiedSession.sessionBearer, rollbackOrder, customerEmail, {
      headers: { "x-customer-bff-key-id": "current", "x-customer-bff-key": customerKeys.bff },
    }), /injected grant audit failure/);
    await rollbackClient.query("rollback");
  } finally {
    await rollbackClient.query("rollback").catch(() => undefined);
    rollbackClient.release();
    await pool.query("drop trigger if exists auray_test_reject_access_grant_audit on audit_events");
    await pool.query("drop function if exists auray_test_reject_access_grant_audit()");
  }
  assert.equal(Number((await pool.query("select count(*)::int as count from orders where order_reference=$1", [rollbackReference])).rows[0]!.count), 0,
    "checkout order insertion rolls back if the verified-access audit insert fails");
  await pool.query("update customer_order_access set revoked_at=clock_timestamp() where order_id=$1 and revoked_at is null", [claimedOrder.id]);
  const accessGrantId = (await pool.query<{ id: string }>("select id from customer_order_access where order_id=$1", [claimedOrder.id])).rows[0]!.id;
  await assert.rejects(pool.query(
    "update customer_order_access set id=$2,revoked_at=clock_timestamp() where id=$1",
    [accessGrantId, randomUUID()],
  ), (error: unknown) => (error as { code?: string })?.code === "P0001",
  "grant primary keys remain immutable even when an update also revokes the grant");
  await assert.rejects(pool.query("update customer_order_access set revoked_at=null where id=$1", [accessGrantId]),
    (error: unknown) => (error as { code?: string })?.code === "P0001",
    "grant revocation cannot be reversed");
  await assert.rejects(pool.query("delete from customer_order_access where id=$1", [accessGrantId]),
    (error: unknown) => (error as { code?: string })?.code === "P0001",
    "revoked grant rows remain retained");
  await assert.rejects(pool.query(
    `insert into customer_order_access(identity_id,order_id,grant_source,source_guest_token_id)
     values((select id from customer_identities where canonical_email=$1),$2,'guest_claim',$3)`,
    [customerEmail, inaccessibleOrder.id, claimedProof.id],
  ), (error: unknown) => (error as { code?: string; constraint?: string })?.code === "23503"
    && (error as { constraint?: string }).constraint === "customer_order_access_source_guest_token_order_fk",
  "PostgreSQL rejects guest-token provenance from a different order");
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_type='customer_order_access' and entity_id=$1 and action='customer_order_access.revoked'", [accessGrantId])).rows[0]!.count), 1,
    "one-way revocation retains its audit event");
  await assert.rejects(customerAuth.getCustomerOrder(claimedOrder.reference, verifiedSession.sessionBearer, customerRequest),
    (error: unknown) => error instanceof CustomerAuthSessionError,
    "revoked access grants no longer authorize customer reads");
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_order_access where order_id=$1 and revoked_at is not null", [claimedOrder.id])).rows[0]!.count), 1);

  assert.equal((await customerAuth.currentSession(verifiedSession.sessionBearer, customerRequest)).authenticated, true);
  await customerAuth.logout(verifiedSession.sessionBearer, verifiedSession.csrfToken, customerRequest);
  await assert.rejects(customerAuth.currentSession(verifiedSession.sessionBearer, customerRequest));

  const lockedEmail = `locked-${randomUUID()}@example.test`;
  const lockedFlow = randomToken();
  const lockedChallenge = await customerAuth.requestCode(lockedEmail, lockedFlow, customerRequest);
  const lockedRow = await pool.query<{ flow_id_hash: string; canonical_email: string; delivery_ciphertext: string }>(
    "select flow_id_hash,canonical_email,delivery_ciphertext from customer_auth_challenges where id=$1", [lockedChallenge.challengeId]);
  const lockedOtp = decryptDeliveryMaterial(Buffer.from(customerKeys.delivery, "base64url"), lockedChallenge.challengeId, lockedRow.rows[0]!.flow_id_hash, lockedRow.rows[0]!.canonical_email, lockedRow.rows[0]!.delivery_ciphertext)!;
  const wrongOtp = lockedOtp === "999999" ? "000000" : "999999";
  for (let attempt = 0; attempt < 5; attempt++) await customerAuth.verifyCode(lockedChallenge.challengeId, wrongOtp, lockedFlow, customerRequest);
  assert.equal(await customerAuth.verifyCode(lockedChallenge.challengeId, lockedOtp, lockedFlow, customerRequest), undefined, "five failed codes permanently exhaust the challenge");
  await assert.rejects(customerAuth.requestCode(lockedEmail, lockedFlow, customerRequestForIp("127.0.0.10")), (error: unknown) => error instanceof CustomerAuthRateLimitError,
    "an exhausted challenge cannot be reused during the resend cooldown");
  await pool.query("update customer_auth_challenges set created_at=clock_timestamp()-interval '61 seconds',resend_after=clock_timestamp()-interval '1 second',expires_at=clock_timestamp()+interval '90 seconds' where id=$1", [lockedChallenge.challengeId]);
  await assert.rejects(customerAuth.requestCode(lockedEmail, lockedFlow, customerRequestForIp("127.0.0.11")), (error: unknown) => {
    if (!(error instanceof CustomerAuthRateLimitError)) return false;
    const response = error.getResponse();
    return typeof response === "object" && response !== null && "retryAfterSeconds" in response
      && Number((response as { retryAfterSeconds: unknown }).retryAfterSeconds) > 60
      && Number((response as { retryAfterSeconds: unknown }).retryAfterSeconds) <= 90;
  }, "an exhausted challenge cannot queue an unusable resend and reports its expiry as Retry-After");
  const exhausted = await pool.query<{ superseded_at: Date | null; delivery_ciphertext: string | null }>("select superseded_at,delivery_ciphertext from customer_auth_challenges where id=$1", [lockedChallenge.challengeId]);
  assert.equal(exhausted.rows[0]?.superseded_at, null);
  assert.ok(exhausted.rows[0]?.delivery_ciphertext);

  const orphanedChallenge = await customerAuth.requestCode(`orphan-${randomUUID()}@example.test`, randomToken(), customerRequest);
  const orphanedRow = await pool.query<{ delivery_outbox_id: string }>("select delivery_outbox_id from customer_auth_challenges where id=$1", [orphanedChallenge.challengeId]);
  await pool.query("update email_outbox set status='processing',attempt_count=1,claimed_until=clock_timestamp()+interval '60 seconds' where id=$1", [orphanedRow.rows[0]!.delivery_outbox_id]);
  await pool.query("delete from customer_auth_challenges where id=$1", [orphanedChallenge.challengeId]);
  await customerAuth.cancelOtpOutbox(orphanedRow.rows[0]!.delivery_outbox_id, orphanedChallenge.challengeId, 1);
  const orphanedOutbox = await pool.query<{ status: string }>("select status from email_outbox where id=$1", [orphanedRow.rows[0]!.delivery_outbox_id]);
  assert.equal(orphanedOutbox.rows[0]?.status, "cancelled", "a claimed OTP outbox row is settled even if retention already removed its challenge");

  const isolatedRateKey = randomBytes(32).toString("base64url");
  const capacityKeys = { ...customerEnv, CUSTOMER_RATE_LIMIT_HMAC_KEYS: JSON.stringify({ isolated: isolatedRateKey }), CUSTOMER_RATE_LIMIT_HMAC_ACTIVE_KEY_ID: "isolated", CUSTOMER_OTP_SEND_LIMIT_15M: "1", CUSTOMER_OTP_SEND_LIMIT_1D: "1" };
  const capacityAuth = new CustomerAuthService(pool, capacityKeys);
  assert.equal(await capacityAuth.reserveDeliveryCapacity(), true);
  assert.equal(await capacityAuth.reserveDeliveryCapacity(), false);
  const isolatedKeyBytes = Buffer.from(isolatedRateKey, "base64url");
  const capacityHashes = ["delivery_15m", "delivery_1d"].map((scope) => createHmac("sha256", isolatedKeyBytes).update(`auray-customer-rate-v1\0${scope}\0global`).digest("hex"));
  const capacityCounters = await pool.query<{ scope: string; count: string }>("select scope,sum(request_count)::text as count from customer_auth_rate_limits where subject_key_hash=any($1::varchar[]) group by scope", [capacityHashes]);
  assert.deepEqual(Object.fromEntries(capacityCounters.rows.map((row) => [row.scope, row.count])), { delivery_15m: "1", delivery_1d: "1" }, "denied capacity reservations do not consume additional delivery quota");

  const atLimitIp = "127.0.0.9";
  const atLimitEmail = `at-limit-${randomUUID()}@example.test`;
  const rateKeyBytes = Buffer.from(customerKeys.rate, "base64url");
  const rateSubjectHash = (scope: string, subject: string) => createHmac("sha256", rateKeyBytes)
    .update(`auray-customer-rate-v1\0${scope}\0${subject}`, "utf8").digest("hex");
  await pool.query(`insert into customer_auth_rate_limits(scope,subject_key_hash,window_started_at,request_count)
      values ('challenge_ip_15m',$1,date_trunc('minute',clock_timestamp())-interval '10 minutes',19),
             ('challenge_email_15m',$2,date_trunc('minute',clock_timestamp())-interval '14 minutes',4)`,
    [rateSubjectHash("challenge_ip_15m", atLimitIp), rateSubjectHash("challenge_email_15m", atLimitEmail)]);
  let atLimitRetryAfter = 0;
  await assert.rejects(customerAuth.requestCode(atLimitEmail, randomToken(), customerRequestForIp(atLimitIp)), (error: unknown) => {
    if (!(error instanceof CustomerAuthRateLimitError)) return false;
    const response = error.getResponse();
    if (typeof response !== "object" || response === null || !("retryAfterSeconds" in response)) return false;
    atLimitRetryAfter = Number((response as { retryAfterSeconds: unknown }).retryAfterSeconds);
    return atLimitRetryAfter > 0;
  });
  assert.ok(atLimitRetryAfter >= 5 * 60, "Retry-After includes the IP bucket that reached its maximum on the blocked request");

  await pool.query("insert into email_delivery_events(outbox_id,provider,provider_event_id,event_type,occurred_at) values($1,'sendbyte',$2,'delivered',clock_timestamp())", [challenge.delivery_outbox_id, `auth-cleanup-${randomUUID()}`]);
  await pool.query("insert into email_delivery_events(outbox_id,provider,provider_event_id,event_type,occurred_at,received_at) values($1,'sendbyte',$2,'deferred',clock_timestamp()-interval '31 days',clock_timestamp()-interval '31 days')", [challenge.delivery_outbox_id, `auth-cleanup-aged-${randomUUID()}`]);
  await pool.query("update email_outbox set created_at=clock_timestamp()-interval '31 days' where event_type='customer.auth.otp'");
  await pool.query("update customer_auth_challenges set delivery_ciphertext=null,delivery_key_id=null");
  await pool.query(`insert into customer_auth_challenges(id,canonical_email,flow_id_hash,code_mac,mac_key_id,delivery_ciphertext,delivery_key_id,created_at,expires_at,resend_after,metadata_delete_after)
    select gen_random_uuid(),'cleanup-'||n||'@example.test',md5('flow-'||n)||md5('flow-right-'||n),md5('mac-'||n)||md5('mac-right-'||n),
      'current',repeat('A',48),'current',clock_timestamp()-interval '10 minutes',
      case when n=1 then clock_timestamp()+interval '5 minutes' else clock_timestamp()-(n*interval '1 second') end,
      clock_timestamp()-interval '9 minutes',clock_timestamp()+interval '30 days'
    from generate_series(1,501) n`);
  await pool.query("update customer_auth_challenges set created_at=clock_timestamp()-interval '31 days',expires_at=clock_timestamp()-interval '6 minutes',metadata_delete_after=clock_timestamp()-interval '31 days' where canonical_email not like 'cleanup-%'");
  await pool.query("update customer_sessions set metadata_delete_after=clock_timestamp()-interval '31 days'");
  await pool.query("update customer_identities set verified_at=clock_timestamp()-interval '31 days'");
  const noOrderIdentityEmail = `no-order-${randomUUID()}@example.test`;
  await pool.query("insert into customer_identities(canonical_email,verified_at) values($1,clock_timestamp())", [noOrderIdentityEmail]);
  await pool.query("update customer_auth_rate_limits set window_started_at=clock_timestamp()-interval '49 hours'");
  await pool.query(`insert into customer_auth_rate_limits(scope,subject_key_hash,window_started_at,request_count)
    select 'delivery_15m',md5('retention-left-'||n::text)||md5('retention-right-'||n::text),
      clock_timestamp()-interval '49 hours'+n*interval '1 millisecond',1 from generate_series(1,1001) n`);
  const expectedCleanup = await pool.query<{ ciphertexts: string; outbox: string; challenges: string; sessions: string; identities: string; rates: string }>(
    `select
       (select count(*)::text from customer_auth_challenges where expires_at <= statement_timestamp() and delivery_ciphertext is not null) as ciphertexts,
       (select count(*)::text from email_outbox e where e.event_type='customer.auth.otp' and e.created_at <= statement_timestamp()-interval '30 days' and not exists(select 1 from email_delivery_events d where d.outbox_id=e.id)) as outbox,
       (select count(*)::text from customer_auth_challenges where metadata_delete_after <= statement_timestamp()) as challenges,
       (select count(*)::text from customer_sessions where metadata_delete_after <= statement_timestamp()) as sessions,
       (select count(*)::text from customer_identities i
          where not exists(select 1 from customer_sessions s where s.identity_id=i.id and s.metadata_delete_after > statement_timestamp())
            and not exists(select 1 from customer_order_access g where g.identity_id=i.id)) as identities,
       (select count(*)::text from customer_auth_rate_limits where window_started_at < statement_timestamp()-interval '48 hours') as rates`);
  customerEnv.CUSTOMER_AUTH_ENABLED = "false";
  const cleanupCounts = await customerAuth.cleanupExpiredMetadata();
  customerEnv.CUSTOMER_AUTH_ENABLED = "true";
  assert.equal(cleanupCounts.deliveryEventsDeleted, 1, "only the event whose received timestamp also passed retention is deleted");
  const retainedEvent = await pool.query<{ count: string }>("select count(*)::text as count from email_delivery_events where outbox_id=$1", [challenge.delivery_outbox_id]);
  assert.equal(retainedEvent.rows[0]?.count, "1");
  assert.equal(cleanupCounts.ciphertextsErased, Math.min(500, Number(expectedCleanup.rows[0]!.ciphertexts)));
  const ciphertextBacklog = await pool.query<{ canonical_email: string; delivery_ciphertext: string | null }>(
    "select canonical_email,delivery_ciphertext from customer_auth_challenges where canonical_email in ('cleanup-1@example.test','cleanup-501@example.test') order by canonical_email");
  assert.equal(ciphertextBacklog.rows.find((row) => row.canonical_email === "cleanup-501@example.test")?.delivery_ciphertext, null,
    "bounded cleanup erases the oldest expired ciphertext first");
  assert.notEqual(ciphertextBacklog.rows.find((row) => row.canonical_email === "cleanup-1@example.test")?.delivery_ciphertext, null,
    "the least-old item remains behind an older bounded backlog");
  assert.equal(cleanupCounts.outboxRowsDeleted, Number(expectedCleanup.rows[0]!.outbox));
  assert.equal(cleanupCounts.challengesDeleted, Number(expectedCleanup.rows[0]!.challenges));
  assert.equal(cleanupCounts.sessionsDeleted, Number(expectedCleanup.rows[0]!.sessions));
  assert.equal(cleanupCounts.identitiesDeleted, Number(expectedCleanup.rows[0]!.identities));
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_identities where canonical_email=$1", [noOrderIdentityEmail])).rows[0]!.count), 0,
    "an identity with no associated permitted orders is removed once no retained session references it");
  assert.equal(Number((await pool.query("select count(*)::int as count from customer_identities i where i.canonical_email=any($1::text[]) and exists(select 1 from customer_order_access g where g.identity_id=i.id)", [[customerEmail, formerIdentityEmail]])).rows[0]!.count), 2,
    "identities referenced by verified-checkout or guest-claim grant history are retained by auth cleanup");
  assert.equal(cleanupCounts.rateBucketsDeleted, Math.min(1000, Number(expectedCleanup.rows[0]!.rates)));
  assert.ok(cleanupCounts.retentionLagSeconds > 0, "remaining eligible rows beyond the deletion batch report positive retention lag");
  await pool.query("update customer_auth_challenges set expires_at=clock_timestamp()-interval '1 second' where canonical_email='cleanup-1@example.test'");
  const finalCleanup = await customerAuth.cleanupExpiredMetadata();
  assert.equal(finalCleanup.ciphertextsErased, 1, "the next bounded pass immediately erases recently expired ciphertext");
  assert.equal(finalCleanup.rateBucketsDeleted, Math.max(0, Number(expectedCleanup.rows[0]!.rates) - cleanupCounts.rateBucketsDeleted),
    "cleanup deletes only the remaining bounded rate-limit rows on its next run");
  assert.equal(finalCleanup.retentionLagSeconds, 0, "a drained bounded cleanup reports no remaining eligible retention lag");
  const revisionColumns = await pool.query<{ table_name: string; column_name: string }>(
    "select table_name,column_name from information_schema.columns where table_schema='public' and column_name='revision' and table_name=any($1::text[])",
    [["product_categories", "products", "product_variants", "variant_stock"]],
  );
  assert.equal(revisionColumns.rows.length, 4, "Schema revisions exist on categories, products, variants and stock");
  const revisionFixtureId = randomUUID();
  const revisionIds = {
    primary: randomUUID(), racePrimary: randomUUID(), subcategory: randomUUID(), product: randomUUID(), variant: randomUUID(),
  };
  const revisionClient = await pool.connect();
  try {
    await revisionClient.query("begin");
    await revisionClient.query("insert into product_categories(id,name,slug) values($1,$2,$3)", [revisionIds.primary, `Synthetic ${revisionFixtureId}`, `synthetic-${revisionFixtureId}`]);
    await revisionClient.query("insert into product_categories(id,name,slug) values($1,$2,$3)", [revisionIds.racePrimary, `Synthetic race ${revisionFixtureId}`, `synthetic-race-${revisionFixtureId}`]);
    await revisionClient.query("insert into product_categories(id,name,slug,parent_id) values($1,$2,$3,$4)", [revisionIds.subcategory, `Synthetic subcategory ${revisionFixtureId}`, `synthetic-sub-${revisionFixtureId}`, revisionIds.primary]);
    await revisionClient.query("insert into products(id,category_id,slug,name) values($1,$2,$3,$4)", [revisionIds.product, revisionIds.subcategory, `synthetic-product-${revisionFixtureId}`, `Synthetic product ${revisionFixtureId}`]);
    await revisionClient.query("insert into product_variants(id,product_id,sku,size,color,price_kobo) values($1,$2,$3,'M','Olive',1000)", [revisionIds.variant, revisionIds.product, `synthetic-${revisionFixtureId}`]);
    await revisionClient.query("insert into variant_stock(variant_id,on_hand,reserved) values($1,5,0)", [revisionIds.variant]);
    const triggerState = await revisionClient.query<{ categoryRevision: number; productRevision: number; variantRevision: number; stockRevision: number }>(
      `select (select revision from product_categories where id=$1) as "categoryRevision",
        (select revision from products where id=$2) as "productRevision",
        (select revision from product_variants where id=$3) as "variantRevision",
        (select revision from variant_stock where variant_id=$3) as "stockRevision"`,
      [revisionIds.subcategory, revisionIds.product, revisionIds.variant],
    );
    assert.deepEqual(triggerState.rows[0], { categoryRevision: 2, productRevision: 2, variantRevision: 1, stockRevision: 1 },
      "product and category revisions advance when related catalogue records are added");
    await revisionClient.query("commit");
  } catch (error) {
    await revisionClient.query("rollback");
    throw error;
  } finally {
    revisionClient.release();
  }
  const revisionActor: McpWriteActor = {
    kind: "mcp-integration", integrationId: `synthetic-test-${revisionFixtureId}`, clientId: "synthetic-test-client",
    requestId: "synthetic-test-request", scopes: ["inventory:adjust", "inventory:read"],
  };
  const revisionCatalogue = new CatalogueService(db);
  const revisionRiskClassifier = new McpWriteAdapters(revisionCatalogue, {} as never, {} as never, {} as never);
  const assertRiskBoundRevision = async (capability: "update_product_content" | "update_category" | "update_variant_details", input: Record<string, unknown>, expectedCode: string) => {
    await assert.rejects(revisionRiskClassifier.classifyRisk(capability, input), (error: unknown) => hasApiError(error, 409, expectedCode));
  };
  const initialProduct = await revisionCatalogue.adminProduct(revisionIds.product);
  await assertRiskBoundRevision("update_product_content", { id: revisionIds.product, expectedRevision: initialProduct.revision + 1, patch: { name: "Future product revision" } }, "PRODUCT_REVISION_CONFLICT");
  const initialCategory = await revisionCatalogue.adminCategory(revisionIds.subcategory);
  await assertRiskBoundRevision("update_category", { id: revisionIds.subcategory, expectedRevision: initialCategory.revision + 1, patch: { isActive: !initialCategory.isActive } }, "CATEGORY_REVISION_CONFLICT");
  const initialVariant = await revisionCatalogue.adminVariant(revisionIds.variant);
  await assertRiskBoundRevision("update_variant_details", { id: revisionIds.variant, expectedRevision: initialVariant.revision + 1, patch: { priceKobo: Number(initialVariant.priceKobo) + 1 } }, "VARIANT_REVISION_CONFLICT");

  const raceRiskClassification = async (target: "product" | "category" | "variant") => {
    const current = target === "product" ? await revisionCatalogue.adminProduct(revisionIds.product)
      : target === "category" ? await revisionCatalogue.adminCategory(revisionIds.subcategory)
        : await revisionCatalogue.adminVariant(revisionIds.variant);
    const patch: Record<string, unknown> = target === "product" ? { name: "Risk race product" }
      : target === "category" ? { parentId: current.parentId }
        : { priceKobo: Number(current.priceKobo) };
    const capability = target === "product" ? "update_product_content" : target === "category" ? "update_category" : "update_variant_details";
    const risk = await revisionRiskClassifier.classifyRisk(capability, { id: target === "product" ? revisionIds.product : target === "category" ? revisionIds.subcategory : revisionIds.variant, expectedRevision: current.revision, patch });
    assert.equal(risk, "routine", `${target} mutation is initially classified as routine against the observed revision`);
    const holder = await pool.connect();
    try {
      await holder.query("begin");
      if (target === "product") await holder.query("select id from products where id=$1 for update", [revisionIds.product]);
      else if (target === "category") await holder.query("select id from product_categories where id=$1 for update", [revisionIds.subcategory]);
      else await holder.query("select id from products where id=$1 for update", [revisionIds.product]);
      const mutation = target === "product" ? revisionCatalogue.adminProductUpdate(revisionIds.product, { name: "Concurrent product mutation" }, current.revision)
        : target === "category" ? revisionCatalogue.adminCategoryUpdate(revisionIds.subcategory, patch, current.revision)
          : revisionCatalogue.adminVariantUpdate(revisionIds.variant, patch, current.revision);
      await waitForLockWaiters(pool, 1, "for update");
      if (target === "product") await holder.query("update products set status='published' where id=$1", [revisionIds.product]);
      else if (target === "category") await holder.query("update product_categories set parent_id=$2 where id=$1", [revisionIds.subcategory, revisionIds.racePrimary]);
      else await holder.query("update product_variants set price_kobo=$2 where id=$1", [revisionIds.variant, Number(current.priceKobo) + 17]);
      await holder.query("commit");
      await assert.rejects(mutation, (error: unknown) => hasApiError(error, 409, target === "product" ? "PRODUCT_REVISION_CONFLICT" : target === "category" ? "CATEGORY_REVISION_CONFLICT" : "VARIANT_REVISION_CONFLICT"));
    } catch (error) {
      await holder.query("rollback").catch(() => undefined);
      throw error;
    } finally { holder.release(); }
  };
  await raceRiskClassification("product");
  await raceRiskClassification("category");
  await raceRiskClassification("variant");
  const categoryRevisionBeforeConcurrentCreates = Number((await pool.query<{ revision: number }>("select revision from product_categories where id=$1", [revisionIds.subcategory])).rows[0]?.revision);
  const createLock = await pool.connect();
  let concurrentProductCreates: Promise<unknown[]> | undefined;
  try {
    await createLock.query("begin");
    await createLock.query("select id from product_categories where id=$1 for no key update", [revisionIds.subcategory]);
    concurrentProductCreates = Promise.all([
      revisionCatalogue.adminProductCreate({ categoryId: revisionIds.subcategory, slug: `synthetic-create-a-${revisionFixtureId}`, name: "Concurrent create A" }),
      revisionCatalogue.adminProductCreate({ categoryId: revisionIds.subcategory, slug: `synthetic-create-b-${revisionFixtureId}`, name: "Concurrent create B" }),
    ]);
    await waitForLockWaiters(pool, 2, "for no key update of c");
  } finally {
    await createLock.query("commit");
    createLock.release();
  }
  assert.ok(concurrentProductCreates);
  const concurrentlyCreatedProducts = await concurrentProductCreates;
  assert.equal(concurrentlyCreatedProducts.length, 2, "simultaneous valid product creations serialize before the category revision trigger");
  const categoryRevisionAfterConcurrentCreates = await pool.query<{ revision: number }>("select revision from product_categories where id=$1", [revisionIds.subcategory]);
  assert.equal(categoryRevisionAfterConcurrentCreates.rows[0]?.revision, categoryRevisionBeforeConcurrentCreates + 2, "both product assignments advance the same category revision exactly once");

  const moveCategoryA = await revisionCatalogue.adminCategoryCreate({ slug: `synthetic-move-a-${revisionFixtureId}`, name: "Move category A", parentId: revisionIds.primary });
  const moveCategoryB = await revisionCatalogue.adminCategoryCreate({ slug: `synthetic-move-b-${revisionFixtureId}`, name: "Move category B", parentId: revisionIds.primary });
  const moveProductA = await revisionCatalogue.adminProductCreate({ categoryId: moveCategoryA.id, slug: `synthetic-move-product-a-${revisionFixtureId}`, name: "Move product A" });
  const moveProductB = await revisionCatalogue.adminProductCreate({ categoryId: moveCategoryB.id, slug: `synthetic-move-product-b-${revisionFixtureId}`, name: "Move product B" });
  const categoryRevisionsBeforeMoves = await pool.query<{ id: string; revision: number }>("select id,revision from product_categories where id=any($1::uuid[]) order by id", [[moveCategoryA.id, moveCategoryB.id]]);
  for (let iteration = 0; iteration < 4; iteration++) {
    const [moveA, moveB] = await Promise.all([
      revisionCatalogue.adminProductUpdate(moveProductA.id, { categoryId: moveCategoryB.id }),
      revisionCatalogue.adminProductUpdate(moveProductB.id, { categoryId: moveCategoryA.id }),
    ]);
    assert.equal(moveA.categoryId, moveCategoryB.id);
    assert.equal(moveB.categoryId, moveCategoryA.id);
    const [reverseA, reverseB] = await Promise.all([
      revisionCatalogue.adminProductUpdate(moveProductA.id, { categoryId: moveCategoryA.id }),
      revisionCatalogue.adminProductUpdate(moveProductB.id, { categoryId: moveCategoryB.id }),
    ]);
    assert.equal(reverseA.categoryId, moveCategoryA.id);
    assert.equal(reverseB.categoryId, moveCategoryB.id);
  }
  const categoryRevisionsAfterMoves = await pool.query<{ id: string; revision: number }>("select id,revision from product_categories where id=any($1::uuid[]) order by id", [[moveCategoryA.id, moveCategoryB.id]]);
  assert.deepEqual(categoryRevisionsAfterMoves.rows.map(({ id, revision }) => [id, revision]), categoryRevisionsBeforeMoves.rows.map(({ id, revision }) => [id, revision + 16]),
    "opposite-direction product reassignments complete with ordered category locks and preserve one revision increment per assignment");
  await assert.rejects(revisionCatalogue.adjustVariantStock(revisionIds.variant, 4, 1, "rollback hook test", {
    ...revisionActor, transactionHook: async () => { throw new Error("intentional transaction hook failure"); },
  }), /intentional transaction hook failure/);
  const rolledBackStock = await pool.query<{ onHand: number; revision: number }>("select on_hand as \"onHand\",revision from variant_stock where variant_id=$1", [revisionIds.variant]);
  assert.deepEqual(rolledBackStock.rows[0], { onHand: 5, revision: 1 }, "a transaction-hook failure rolls back the mutation");
  const concurrentAdjustments = await Promise.allSettled([
    revisionCatalogue.adjustVariantStock(revisionIds.variant, 4, 1, "concurrent adjustment A", revisionActor),
    revisionCatalogue.adjustVariantStock(revisionIds.variant, 6, 1, "concurrent adjustment B", { ...revisionActor, requestId: "synthetic-test-request-2" }),
  ]);
  assert.equal(concurrentAdjustments.filter((result) => result.status === "fulfilled").length, 1);
  const staleAdjustment = concurrentAdjustments.find((result) => result.status === "rejected");
  assert.ok(staleAdjustment?.status === "rejected" && hasApiError(staleAdjustment.reason, 409, "STOCK_REVISION_CONFLICT"),
    "concurrent adjustments with the same expected revision cannot overwrite one another");
  const adjustedStock = await pool.query<{ revision: number }>("select revision from variant_stock where variant_id=$1", [revisionIds.variant]);
  assert.equal(adjustedStock.rows[0]?.revision, 2);
  const revisionCleanupClient = await pool.connect();
  try {
    await revisionCleanupClient.query("begin");
    await revisionCleanupClient.query("delete from variant_stock where variant_id=$1", [revisionIds.variant]);
    await revisionCleanupClient.query("delete from product_variants where id=$1", [revisionIds.variant]);
    await revisionCleanupClient.query("delete from products where id=$1", [revisionIds.product]);
  await revisionCleanupClient.query("delete from products where slug like $1", [`synthetic-create-%-${revisionFixtureId}`]);
  await revisionCleanupClient.query("delete from products where slug like $1", [`synthetic-move-product-%-${revisionFixtureId}`]);
  await revisionCleanupClient.query("delete from product_categories where id=any($1::uuid[])", [[moveCategoryA.id, moveCategoryB.id, revisionIds.subcategory]]);
    await revisionCleanupClient.query("delete from product_categories where id=$1", [revisionIds.primary]);
    await revisionCleanupClient.query("delete from product_categories where id=$1", [revisionIds.racePrimary]);
    // Audit events are append-only by database invariant, so keep these uniquely
    // identified integration records after removing the catalogue fixture.
    await revisionCleanupClient.query("commit");
  } catch (error) {
    await revisionCleanupClient.query("rollback");
    throw error;
  } finally {
    revisionCleanupClient.release();
  }
  const customerMigration = await pool.query<{ name: string; nullable: string | null }>(
    `select c.column_name as name,c.is_nullable as nullable from information_schema.columns c
      where c.table_schema='public' and ((c.table_name='customers' and c.column_name=any($1::text[]))
        or (c.table_name='orders' and c.column_name='customer_id'))`,
    [["id", "display_name", "email", "phone", "whatsapp_number", "normalized_name", "normalized_email", "normalized_phone", "normalizer_version", "source_order_id", "created_at", "updated_at"]],
  );
  assert.equal(customerMigration.rows.find((row) => row.name === "customer_id")?.nullable, "YES", "historical orders can be read during the expand/backfill rollout");
  assert.equal(customerMigration.rows.filter((row) => row.name !== "customer_id").length, 12, "customer profiles persist contact, normalization, provenance, and timestamps");
  const customerIndexes = await pool.query<{ name: string; definition: string }>(
    "select indexname as name,indexdef as definition from pg_indexes where schemaname='public' and tablename='customers'",
  );
  assert.equal(customerIndexes.rows.some((row) => row.name === "customers_source_order_uq"), true, "source-order provenance is unique for retry safety");
  assert.equal(customerIndexes.rows.some((row) => /unique/i.test(row.definition) && /normalized_(email|phone)/.test(row.definition)), false,
    "shared contact match values are never unique constraints");
  const customerForeignKey = await pool.query<{ validated: boolean }>(
    "select convalidated as validated from pg_constraint where conrelid='public.orders'::regclass and conname='orders_customer_id_customers_id_fk'",
  );
  assert.equal(customerForeignKey.rows[0]?.validated, true, "the restrictive customer link is validated by migration 0028");
  const orderContactColumns = await pool.query<{ column_name: string; is_nullable: string }>(
    "select column_name,is_nullable from information_schema.columns where table_schema='public' and table_name='orders' and column_name=any($1::text[])",
    [["customer_whatsapp", "customer_order_note"]],
  );
  assert.deepEqual(orderContactColumns.rows.sort((left, right) => left.column_name.localeCompare(right.column_name)), [
    { column_name: "customer_order_note", is_nullable: "YES" },
    { column_name: "customer_whatsapp", is_nullable: "YES" },
  ], "new order contact snapshots are nullable for historical records and legacy clients");
  const whatsappConstraint = await pool.query<{ count: string }>(
    "select count(*)::text as count from pg_constraint where conrelid='public.orders'::regclass and conname='orders_customer_whatsapp_e164_check' and contype='c'",
  );
  assert.equal(whatsappConstraint.rows[0]?.count, "1", "the Drizzle schema and migration retain one nullable E.164 format constraint");
  await pool.query("truncate store_settings");
  await pool.query("insert into store_settings(id,business_name) values(1,'Legacy inventory threshold setting')");
  const inventoryThresholdMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0029_inventory_low_stock_threshold.sql", import.meta.url))).digest("hex");
  const mcpFoundationMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0030_mcp_foundation.sql", import.meta.url))).digest("hex");
  const mcpWriteRevisionsMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0031_mcp_write_revisions.sql", import.meta.url))).digest("hex");
  const mcpActionExecutionMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0032_mcp_action_execution.sql", import.meta.url))).digest("hex");
  const mcpActionGenerationMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0033_mcp_action_gate_generation.sql", import.meta.url))).digest("hex");
  const mcpWriteGateMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0034_mcp_write_gate.sql", import.meta.url))).digest("hex");
  const mcpAuthorizationBasisMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0035_aberrant_zombie.sql", import.meta.url))).digest("hex");
  const customerAuthMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0036_customer_auth.sql", import.meta.url))).digest("hex");
  const customerAuthCleanupMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0037_customer_auth_cleanup.sql", import.meta.url))).digest("hex");
  const customerOrderAccessMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0038_customer_order_access.sql", import.meta.url))).digest("hex");
  const customerClaimRateLimitMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0039_customer_claim_rate_limit_scope.sql", import.meta.url))).digest("hex");
  const refundFeePolicyMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0040_refund_fee_policy_version.sql", import.meta.url))).digest("hex");
  const refundV2GuardMigrationHash = createHash("sha256").update(await readFile(new URL("../../drizzle/0041_refund_v2_success_fee_guard.sql", import.meta.url))).digest("hex");
  const customerOrderAccessMigration = await readFile(new URL("../../drizzle/0038_customer_order_access.sql", import.meta.url), "utf8");
  assert.ok(customerOrderAccessMigration.indexOf('ALTER TABLE "customer_auth_rate_limits"') < customerOrderAccessMigration.indexOf('CREATE TABLE "customer_order_access"'),
    "the one-transaction Drizzle migration acquires the OTP rate-limit lock before customer identity/FK locks");
  const businessSettingsMigrationClient = await pool.connect();
  await businessSettingsMigrationClient.query("begin");
  try {
    await rewindCustomerAuthMigration(businessSettingsMigrationClient, [customerAuthMigrationHash, customerAuthCleanupMigrationHash, customerOrderAccessMigrationHash, customerClaimRateLimitMigrationHash, refundFeePolicyMigrationHash, refundV2GuardMigrationHash]);
    await rewindMcpWriteRevisionMigration(businessSettingsMigrationClient, mcpWriteRevisionsMigrationHash);
    await businessSettingsMigrationClient.query("alter table store_settings drop constraint if exists store_settings_low_stock_threshold_range, drop column if exists low_stock_threshold");
    // Rewind the following MCP migrations too, so Drizzle can replay 0029 onward
    // in order instead of treating a later migration as already current.
    await businessSettingsMigrationClient.query("drop table if exists mcp_action_events, mcp_actions, mcp_grants, mcp_audit_events, mcp_owner_settings, mcp_clients, mcp_oauth_records");
    await businessSettingsMigrationClient.query("delete from drizzle.__drizzle_migrations where hash = any($1::text[])", [[inventoryThresholdMigrationHash, mcpFoundationMigrationHash, mcpActionExecutionMigrationHash, mcpActionGenerationMigrationHash, mcpWriteGateMigrationHash, mcpAuthorizationBasisMigrationHash]]);
    await businessSettingsMigrationClient.query("commit");
  } catch (error) {
    await businessSettingsMigrationClient.query("rollback");
    throw error;
  } finally {
    businessSettingsMigrationClient.release();
  }
  await migrate(db, { migrationsFolder });
  await migrate(db, { migrationsFolder });
  const orderAccessDefinition = await pool.query<{ checkNames: string[]; foreignKeys: string[]; indexNames: string[]; timestampDefault: string | null; triggerCount: number }>(
    `select
       (select to_json(array_agg(conname order by conname)) from pg_constraint where conrelid='customer_order_access'::regclass and contype='c') as "checkNames",
       (select to_json(array_agg(conname order by conname)) from pg_constraint where conrelid='customer_order_access'::regclass and contype='f') as "foreignKeys",
       (select to_json(array_agg(indexname order by indexname)) from pg_indexes where tablename='customer_order_access') as "indexNames",
       (select column_default from information_schema.columns where table_name='customer_order_access' and column_name='granted_at') as "timestampDefault",
       (select count(*)::int from pg_trigger where tgrelid='customer_order_access'::regclass and not tgisinternal) as "triggerCount"`);
  assert.match(orderAccessDefinition.rows[0]!.checkNames.join(" "), /source_provenance/);
  assert.equal(orderAccessDefinition.rows[0]!.foreignKeys.length, 3, "identity, order and token provenance use restrictive foreign keys");
  assert.match(orderAccessDefinition.rows[0]!.indexNames.join(" "), /active_order_uq/);
  assert.match(orderAccessDefinition.rows[0]!.timestampDefault ?? "", /clock_timestamp\(\)/);
  assert.equal(orderAccessDefinition.rows[0]!.triggerCount, 1, "grant rows permit only audited one-way revocation and cannot be deleted");
  const claimScopeConstraint = await pool.query<{ definition: string }>(
    "select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid='customer_auth_rate_limits'::regclass and conname='customer_auth_rate_limits_scope_check'");
  assert.match(claimScopeConstraint.rows[0]!.definition, /claim_ip_15m/);
  const accessLedger = await pool.query<{ count: string }>(
    "select count(*)::text as count from drizzle.__drizzle_migrations where hash=any($1::text[])",
    [[customerOrderAccessMigrationHash, customerClaimRateLimitMigrationHash]],
  );
  assert.equal(Number(accessLedger.rows[0]?.count), 2, "fresh/upgrade migration and rerun leave both customer migrations committed exactly once");
  assert.equal(Number((await pool.query("select count(*)::int as count from store_settings")).rows[0]!.count), 1,
    "forward migrations preserve pre-existing owner settings");
  assert.equal(Number((await pool.query("select low_stock_threshold from store_settings where id=1")).rows[0]!.low_stock_threshold), 5,
    "the inventory threshold migration backfills existing settings to the default");
  const deliveryProbe = randomUUID();
  const deliveryProbeRow = (await pool.query<{ id: string }>(
    "insert into email_outbox (idempotency_key,event_type,recipient,payload) values ($1,'guest_order.status','review@example.test','{}') returning id",
    [`cod409:delivery-transition:${deliveryProbe}`],
  )).rows[0]!;
  const deliveryProbeMessageId = `sendbyte-review-${deliveryProbe}`;
  await pool.query("update email_outbox set provider_message_id=$2,delivery_status='delivered' where id=$1", [deliveryProbeRow.id, deliveryProbeMessageId]);
  const notifications = new NotificationsService(pool, {} as EmailSender);
  await notifications.recordDelivery({ eventId: `complaint-${deliveryProbe}`, providerMessageId: deliveryProbeMessageId, status: "complained", retryable: false });
  assert.equal((await pool.query("select delivery_status from email_outbox where id=$1", [deliveryProbeRow.id])).rows[0]!.delivery_status, "complained",
    "a complaint arriving after delivery becomes the current delivery state");
  await notifications.recordDelivery({ eventId: `old-delivery-${deliveryProbe}`, providerMessageId: deliveryProbeMessageId, status: "delivered", retryable: false, createdAt: new Date(0) });
  assert.equal((await pool.query("select delivery_status from email_outbox where id=$1", [deliveryProbeRow.id])).rows[0]!.delivery_status, "complained",
    "an older delivery replay cannot overwrite a later complaint");
  await context.test("admin-auth migration backfills populated legacy recovery state and revokes incompatible sessions", async () => {
    const hashFor = async (name: string) => createHash("sha256").update(await readFile(new URL(`../../drizzle/${name}`, import.meta.url))).digest("hex");
    const recoveryMigrationHash = await hashFor("0013_admin_auth_recovery_state.sql");
    const securityMigrationHash = await hashFor("0012_admin_auth_security.sql");
    const draftRevisionMigrationHash = await hashFor("0014_policy_draft_revision.sql");
    const refundIntegrityMigrationHash = await hashFor("0015_parallel_vision.sql");
    const refundChargeLimitMigrationHash = await hashFor("0016_slimy_the_fury.sql");
    const refundMerchantIdentityMigrationHash = await hashFor("0017_refund_merchant_identity.sql");
    const refundDispatchFeeMigrationHash = await hashFor("0018_secret_silvermane.sql");
    const refundWebhookClaimMigrationHash = await hashFor("0019_refund_webhook_claim_token.sql");
    const sendByteDeliveryTrackingMigrationHash = await hashFor("0020_sendbyte_delivery_tracking.sql");
    const sendByteSenderSnapshotMigrationHash = await hashFor("0021_superb_changeling.sql");
    const productMediaLifecycleMigrationHash = await hashFor("0022_product_media_lifecycle.sql");
    const businessSettingsMigrationHash = await hashFor("0023_business_settings_owner_contract.sql");
    const orderWhatsappNoteMigrationHash = await hashFor("0027_order_whatsapp_note_snapshot.sql");
    const mediaOrphanFenceMigrationHash = await hashFor("0026_product_media_orphan_fences.sql");
    const customerRecordsMigrationHash = await hashFor("0028_customer_records.sql");
    const inventoryThresholdMigrationHash = await hashFor("0029_inventory_low_stock_threshold.sql");
    const accountSecurityMigrationHash = await hashFor("0024_admin_account_security.sql");
    const productDeletionLifecycleMigrationHash = await hashFor("0025_product_deletion_lifecycle.sql");
    const revertRefundMigrations = async (migrationClient: PoolClient) => {
      await migrationClient.query("drop trigger if exists orders_enqueue_email on orders");
      await migrationClient.query("drop function if exists auray_enqueue_order_email()");
      await migrationClient.query("alter table provider_webhook_events drop column if exists processing_claim_token");
      await migrationClient.query("alter table refund_attempts drop constraint if exists refund_attempts_dispatch_fee_bearer_check, drop column if exists dispatch_fee_bearer");
      await migrationClient.query("drop index if exists refund_attempts_one_active_per_charge_uq");
      await migrationClient.query("drop index if exists email_outbox_provider_message_idx");
      await migrationClient.query("alter table email_outbox drop column if exists sender_email");
      await migrationClient.query("alter table email_outbox drop constraint if exists email_outbox_delivery_status_check, drop column if exists provider_message_id, drop column if exists delivery_status");
      await migrationClient.query("drop index if exists refund_attempts_provider_refund_id_uq, refund_attempts_one_attempt_per_request_uq, refund_attempts_reconcile_idx, refund_events_provider_event_uq, refund_requests_one_active_per_payment_uq");
      await migrationClient.query("alter table refund_attempts drop column provider_idempotency_key, drop column provider_refund_id, drop column provider_charge_id, drop column requested_amount, drop column refunded_amount, drop column provider_fee_amount, drop column provider_fee_bearer, drop column dispatched_at, drop column reconcile_lease_token, drop column reconcile_lease_until, drop column failure_code");
      await migrationClient.query("alter table refund_events drop column provider_event_id, drop column payload_sha256, drop column signature_verified_at");
      await migrationClient.query("alter table refund_requests drop constraint if exists refund_requests_provider_merchant_id_format, drop constraint if exists refund_requests_provider_environment_check, drop column if exists provider_merchant_id, drop column if exists provider_environment");
      await migrationClient.query("alter table refund_requests drop column request_hash, drop column provider_scope_hash");
      await migrationClient.query("delete from drizzle.__drizzle_migrations where hash = any($1::text[])", [[refundIntegrityMigrationHash, refundChargeLimitMigrationHash, refundMerchantIdentityMigrationHash, refundDispatchFeeMigrationHash, refundWebhookClaimMigrationHash, sendByteDeliveryTrackingMigrationHash, sendByteSenderSnapshotMigrationHash]]);
    };
    assert.ok((await pool.query("select 1 from drizzle.__drizzle_migrations where hash=$1", [recoveryMigrationHash])).rowCount,
      "the schema migration ledger contains the expected recovery migration");
    const revertRecoveryStateMigration = async () => {
      const migrationClient = await pool.connect();
      await migrationClient.query("begin");
      try {
        await rewindCustomerAuthMigration(migrationClient, [customerAuthMigrationHash, customerAuthCleanupMigrationHash, customerOrderAccessMigrationHash, customerClaimRateLimitMigrationHash, refundFeePolicyMigrationHash, refundV2GuardMigrationHash]);
        // Rewind the current MCP head before replaying the older history below.
        await rewindMcpWriteRevisionMigration(migrationClient, mcpWriteRevisionsMigrationHash);
        await migrationClient.query("drop table if exists mcp_action_events, mcp_actions, mcp_grants, mcp_audit_events, mcp_owner_settings, mcp_clients, mcp_oauth_records");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash = any($1::text[])", [[mcpFoundationMigrationHash, mcpActionExecutionMigrationHash, mcpActionGenerationMigrationHash, mcpWriteGateMigrationHash, mcpAuthorizationBasisMigrationHash]]);
        await migrationClient.query("alter table orders drop constraint if exists orders_customer_fk, drop column if exists customer_id");
        await migrationClient.query("drop table if exists customers");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [customerRecordsMigrationHash]);
        await migrationClient.query("alter table orders drop constraint if exists orders_customer_whatsapp_e164_check, drop column if exists customer_order_note, drop column if exists customer_whatsapp");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [orderWhatsappNoteMigrationHash]);
        await migrationClient.query("drop table if exists admin_account_security_challenges");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [accountSecurityMigrationHash]);
      await migrationClient.query("drop table if exists product_media_orphans");
      await migrationClient.query("alter table product_media drop constraint if exists product_media_upload_protocol_check, drop column if exists upload_protocol");
      await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [mediaOrphanFenceMigrationHash]);
        // Keep the migration ledger rewound to the simulated schema head. Otherwise
        // Drizzle will not replay 0024 after 0025 has already been recorded.
        await migrationClient.query("alter table products drop constraint if exists products_deletion_state_check, drop column if exists deletion_state");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [productDeletionLifecycleMigrationHash]);
        // Rewind the current head migration before removing older entries so Drizzle
        // can replay the intentionally simulated legacy schema in order.
        await migrationClient.query("alter table store_settings drop constraint if exists store_settings_business_name_nonempty, drop constraint if exists store_settings_version_positive, drop constraint if exists store_settings_low_stock_threshold_range, drop column if exists low_stock_threshold, drop column if exists created_at, drop column if exists version, drop column if exists whatsapp_url");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [inventoryThresholdMigrationHash]);
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [businessSettingsMigrationHash]);
        await migrationClient.query("alter table product_media drop constraint if exists product_media_storage_state_check, drop column if exists storage_state");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [productMediaLifecycleMigrationHash]);
        await revertRefundMigrations(migrationClient);
        // Rewind later migrations too; Drizzle only reapplies versions after its latest ledger entry.
        await migrationClient.query("alter table policy_drafts drop constraint policy_drafts_revision_positive");
        await migrationClient.query("alter table policy_drafts drop column revision");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [draftRevisionMigrationHash]);
        await migrationClient.query("drop table admin_mfa_recovery_grants");
        await migrationClient.query("alter table admin_auth_challenges drop constraint admin_auth_challenges_purpose_check");
        await migrationClient.query("alter table admin_auth_challenges add constraint admin_auth_challenges_purpose_check check (purpose in ('enroll','verify'))");
        await migrationClient.query("alter table admin_users drop constraint admin_users_mfa_state_check");
        await migrationClient.query("alter table admin_users drop column mfa_state");
        await migrationClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [recoveryMigrationHash]);
        await migrationClient.query("commit");
      } catch (error) {
        await migrationClient.query("rollback");
        throw error;
      } finally {
        migrationClient.release();
      }
    };
    await revertRecoveryStateMigration();
    await pool.query("truncate admin_auth_challenges, admin_auth_rate_limits, admin_recovery_codes, admin_sessions, admin_users, audit_events cascade");
    await pool.query("insert into policy_drafts(id,content) values (1,'pre-revision draft')");
    await pool.query("alter table admin_users drop constraint admin_users_single_owner_id");
    await pool.query("insert into admin_users (id,email,password_hash) values (1,'legacy-owner@example.invalid','legacy-hash'),(2,'active-legacy@example.invalid','legacy-hash'),(3,'operator-reset@example.invalid','unknown-password-hash')");
    await pool.query("update admin_users set totp_secret_encrypted='encrypted-key:v1',totp_enabled_at=clock_timestamp() where id=2");
    await pool.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.bootstrap_completed','admin_user','1','{}'),(1,'admin.mfa_recovery_started','admin_auth_challenge','legacy-grant','{}'),(2,'admin.bootstrap_completed','admin_user','2','{}'),(2,'admin.mfa_enrolled','admin_user','2','{}'),(3,'admin.bootstrap_completed','admin_user','3','{}'),(null,'admin.operator_recovery','admin_user','3','{}')");
    await pool.query("insert into admin_sessions (admin_user_id,token_hash,csrf_token_hash,credential_version,created_at,expires_at) values (1,$1,$2,1,clock_timestamp(),clock_timestamp()+interval '1 hour'),(2,$3,$4,1,clock_timestamp(),clock_timestamp()+interval '1 hour'),(3,$5,$6,1,clock_timestamp(),clock_timestamp()+interval '1 hour')", ["a".repeat(64), "b".repeat(64), "c".repeat(64), "d".repeat(64), "e".repeat(64), "f".repeat(64)]);
    await pool.query("insert into store_settings(id,business_name) values(1,'   ')");
    await migrate(db, { migrationsFolder });
    assert.equal((await pool.query("select business_name from store_settings where id=1")).rows[0]!.business_name, "   ",
      "migration preserves a blank legacy business name without inventing a replacement");
    assert.equal((await pool.query<{ convalidated: boolean }>("select convalidated from pg_constraint where conname='store_settings_business_name_nonempty'")).rows[0]!.convalidated, false,
      "the nonempty name constraint is staged until legacy data is corrected");
    await pool.query("update store_settings set business_name='Auray Legacy' where id=1");
    await assert.rejects(pool.query("update store_settings set business_name='   ' where id=1"), { code: "23514" },
      "the staged check still rejects new invalid values");
    assert.equal((await pool.query("select revision from policy_drafts where id=1")).rows[0]!.revision, 1,
      "the new draft revision migration backfills a populated older draft");
    const migratedOwners = await pool.query<{ id: number; mfa_state: string }>("select id,mfa_state from admin_users order by id");
    assert.deepEqual(migratedOwners.rows.map((owner) => [owner.id, owner.mfa_state]), [[1, "recovery_pending"], [2, "active"], [3, "recovery_pending"]],
      "legacy recovery, active TOTP, and NULL-actor operator reset rows receive safe distinct states");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where admin_user_id in (1,3) and revoked_at is not null")).rows[0]!.count), 2,
      "sessions for legacy recovery and operator-reset owners are revoked");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where admin_user_id=2 and revoked_at is null")).rows[0]!.count), 1,
      "an active legacy owner keeps its compatible pre-0013 session");
    await pool.query("truncate admin_sessions,admin_users,audit_events cascade");
    await pool.query("alter table admin_users add constraint admin_users_single_owner_id check (id=1)");
    await revertRecoveryStateMigration();
    const legacyClient = await pool.connect();
    await legacyClient.query("begin");
    try {
      await legacyClient.query("drop table admin_auth_challenges,admin_auth_rate_limits,admin_recovery_codes");
      await legacyClient.query("alter table admin_sessions drop constraint admin_sessions_csrf_hash_format");
      await legacyClient.query("alter table admin_sessions drop constraint admin_sessions_credential_version_positive");
      await legacyClient.query("alter table admin_sessions drop column csrf_token_hash,drop column credential_version");
      await legacyClient.query("alter table admin_users drop constraint admin_users_credential_version_positive");
      await legacyClient.query("alter table admin_users drop column totp_secret_encrypted,drop column totp_enabled_at,drop column totp_last_step,drop column credential_version");
      await legacyClient.query("delete from drizzle.__drizzle_migrations where hash=$1", [securityMigrationHash]);
      await legacyClient.query("commit");
    } catch (error) {
      await legacyClient.query("rollback");
      throw error;
    } finally {
      legacyClient.release();
    }
    await pool.query("truncate admin_sessions,admin_users,audit_events cascade");
    await pool.query("insert into admin_users (id,email,password_hash) values (1,'pre-auth-migration@example.invalid','legacy-password-hash')");
    await pool.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.bootstrap_completed','admin_user','1','{}')");
    await pool.query("insert into admin_sessions (admin_user_id,token_hash,created_at,last_activity_at,expires_at) values (1,$1,clock_timestamp(),clock_timestamp(),clock_timestamp()+interval '1 hour')", ["9".repeat(64)]);
    await migrate(db, { migrationsFolder });
    assert.equal((await pool.query("select mfa_state from admin_users where id=1")).rows[0]!.mfa_state, "initial_enrollment",
      "a populated pre-0012 owner with a bootstrap record enters initial enrollment");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where revoked_at is not null")).rows[0]!.count), 1,
      "0012 revokes a populated pre-auth legacy session before credentials can be used under the new auth model");
  });

  await context.test("MCP OAuth registration, resource validation, code use, refresh replay, scope reduction and revocation use PostgreSQL", async () => {
    const envKeys = ["MCP_ENABLED", "MCP_RESOURCE_URI", "MCP_OAUTH_ISSUER", "MCP_OAUTH_JWKS", "MCP_COOKIE_KEYS", "ADMIN_AUTH_ORIGIN"] as const;
    const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const signingJwk = { ...(privateKey.export({ format: "jwk" }) as Record<string, unknown>), kid: `pg-${randomUUID()}`, alg: "RS256", use: "sig" };
    const resourceUri = "https://api.example.test/mcp";
    const issuer = "https://api.example.test/oauth";
    process.env.MCP_ENABLED = "true";
    process.env.MCP_RESOURCE_URI = resourceUri;
    process.env.MCP_OAUTH_ISSUER = issuer;
    process.env.MCP_OAUTH_JWKS = JSON.stringify({ keys: [signingJwk] });
    process.env.MCP_COOKIE_KEYS = randomBytes(32).toString("base64url");
    process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.test";

    const ownerSetting = await pool.query<{ access_enabled: boolean }>("select access_enabled from mcp_owner_settings where id=1");
    const wasEnabled = ownerSetting.rows[0]?.access_enabled === true;
    const persistence = new McpPersistenceService(pool);
    const service = new McpService(persistence, {
      authenticate: async () => ({ adminId: 1 }),
      verifyFreshOwner: async () => true,
    } as unknown as AdminAuthService);
    const provider = (service as unknown as { provider: InstanceType<typeof Provider> }).provider;
    assert.ok(provider, "expected the production MCP service to initialize the OAuth provider against PostgreSQL");
    const adapter = (model: string) => new PostgresOidcAdapter(model, pool);
    const clientRecords: string[] = [];
    const clientIds: string[] = [];
    let orphanId: string | undefined;
    let server: ReturnType<typeof createServer> | undefined;

    const register = async (name: string) => {
      const clientId = `https://agent-${randomUUID()}.example.test/mcp`;
      const result = await service.registerClient({ headers: {} } as never, {
        clientId, name, applicationType: "native", redirectUris: ["http://127.0.0.1:43123/callback"],
      }) as { data: { id: string } };
      clientIds.push(clientId);
      clientRecords.push(result.data.id);
      return { clientId, recordId: result.data.id };
    };

    const postToken = async (values: Record<string, string>) => {
      const response = await fetch(tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(values),
      });
      const body = await response.json() as Record<string, unknown>;
      return { response, body };
    };

    let tokenEndpoint = "";
    try {
      await pool.query("insert into admin_users(id,email,password_hash,mfa_state) values(1,$1,'isolated-mcp-test','active') on conflict(id) do nothing", [`mcp-owner-${randomUUID()}@example.test`]);
      await persistence.setOwnerAccess(true, 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_audit_events where action='access.enabled' and details->>'ownerId'='1'")).rows[0]!.count) > 0, true,
        "global access state and its audit record are committed together");
      const original = await register("Original client metadata");
      const activityAction = (await pool.query<{ id: string }>(
        `insert into mcp_actions(owner_admin_id,integration_id,oauth_client_id,capability,schema_version,normalized_arguments,request_digest,idempotency_key,operation_target,expected_state,required_scopes,grant_version,owner_access_generation,write_gate_generation,risk,status,expires_at)
         values(1,$1,$2,'update_product_content',1,'{}'::jsonb,$3,$4,'update_product_content:fixture','{}'::jsonb,array['catalogue:write'],1,1,1,'sensitive','pending',clock_timestamp()+interval '10 minutes') returning id`,
        [original.recordId, original.clientId, createHash("sha256").update(randomUUID()).digest("hex"), `activity-${randomUUID()}`],
      )).rows[0]!;
      await pool.query(
        `insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,created_at)
         values($1,'integration',$2,$3,'update_product_content','proposed','succeeded',clock_timestamp())`,
        [activityAction.id, original.recordId, original.clientId],
      );
      const activity = await persistence.ownerActionActivity(1);
      const proposalActivity = activity.find((item) => item.details.actionId === activityAction.id);
      assert.equal(proposalActivity?.action, "proposed");
      assert.equal(proposalActivity?.client_name, "Original client metadata");
      assert.equal(proposalActivity?.details.status, "pending");
      assert.ok(proposalActivity?.occurred_at instanceof Date, "owner activity projects the event's persisted timestamp");
      const originalProviderClient = await adapter("Client").find(original.clientId);
      assert.equal(originalProviderClient?.client_name, "Original client metadata");
      await assert.rejects(service.registerClient({ headers: {} } as never, {
        clientId: original.clientId, name: "Replacement metadata", applicationType: "native", redirectUris: ["http://127.0.0.1:43123/callback"],
      }));
      assert.equal((await adapter("Client").find(original.clientId))?.client_name, "Original client metadata",
        "a duplicate Auray client ID cannot overwrite provider metadata");

      orphanId = `https://orphan-${randomUUID()}.example.test/mcp`;
      const orphanMetadata = { client_id: orphanId, client_name: "Pre-existing provider record", application_type: "native", redirect_uris: ["http://127.0.0.1:43123/callback"], response_types: ["code"], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none" };
      await adapter("Client").upsert(orphanId, orphanMetadata);
      await assert.rejects(service.registerClient({ headers: {} } as never, {
        clientId: orphanId, name: "Should roll back", applicationType: "native", redirectUris: ["http://127.0.0.1:43123/callback"],
      }));
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_clients where client_id=$1", [orphanId])).rows[0]!.count), 0,
        "a provider-side uniqueness conflict rolls back the Auray client row");
      assert.deepEqual(await adapter("Client").find(orphanId), orphanMetadata,
        "a provider-side uniqueness conflict preserves the existing provider metadata");

      const callback = provider.callback();
      server = createServer((request, response) => {
        const url = request.url ?? "/";
        if (!url.startsWith("/oauth/")) { response.statusCode = 404; response.end(); return; }
        request.url = url.slice("/oauth".length);
        callback(request, response);
      });
      await new Promise<void>((resolveListen, rejectListen) => {
        server!.once("error", rejectListen);
        server!.listen(0, "127.0.0.1", resolveListen);
      });
      const address = server.address() as AddressInfo;
      tokenEndpoint = `http://127.0.0.1:${address.port}/oauth/token`;

      const resourceClient = await register("Resource validation client");
      const consentUrl = new URL(`/oauth/auth`, `http://127.0.0.1:${address.port}`);
      consentUrl.search = new URLSearchParams({
        client_id: resourceClient.clientId,
        redirect_uri: "http://127.0.0.1:43123/callback",
        response_type: "code",
        scope: "mcp:diagnostic",
        code_challenge: createHash("sha256").update("h".repeat(43)).digest("base64url"),
        code_challenge_method: "S256",
        resource: resourceUri,
        state: randomUUID(),
      }).toString();
      const consentResponse = await fetch(consentUrl, {
        redirect: "manual",
        headers: { "x-forwarded-proto": "https", "x-forwarded-host": "api.example.test" },
      });
      assert.equal(consentResponse.status, 303, "OAuth creates an owner consent interaction");
      const consentLocation = new URL(consentResponse.headers.get("location")!);
      assert.equal(consentLocation.origin, "https://admin.example.test");
      const consentInteractionId = consentLocation.searchParams.get("interaction");
      assert.ok(consentInteractionId);
      const consentInteraction = await provider.Interaction.find(consentInteractionId);
      assert.ok(consentInteraction);
      assert.equal(new URL(consentInteraction.returnTo).protocol, "https:", "trusted TLS proxy scheme is retained in the OAuth resume URL");
      assert.equal(new URL(consentInteraction.returnTo).host, "api.example.test");
      const denied = await service.completeInteraction({ headers: {} } as never, { uid: consentInteractionId, approve: false, scopes: [] });
      assert.equal((denied as { data: { approved: boolean } }).data.approved, false);
      assert.equal((await provider.Interaction.find(consentInteractionId))?.result?.error, "access_denied",
        "the denial decision is stored through the same transaction as its audit event");
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_audit_events where action='authorization.denied' and outcome='denied'")).rows[0]!.count) > 0, true);

      const unsupportedResourceUrl = new URL(`/oauth/auth`, `http://127.0.0.1:${address.port}`);
      unsupportedResourceUrl.search = new URLSearchParams({
        client_id: resourceClient.clientId,
        redirect_uri: "http://127.0.0.1:43123/callback",
        response_type: "code",
        scope: "mcp:diagnostic",
        code_challenge: createHash("sha256").update("v".repeat(43)).digest("base64url"),
        code_challenge_method: "S256",
        resource: "https://attacker.example.test/mcp",
        state: randomUUID(),
      }).toString();
      const unsupportedResourceResponse = await fetch(unsupportedResourceUrl, { redirect: "manual" });
      assert.equal(unsupportedResourceResponse.status, 303,
        "OAuth redirects a validated authorization error to the registered client callback");
      const unsupportedResourceRedirect = new URL(unsupportedResourceResponse.headers.get("location")!);
      assert.equal(unsupportedResourceRedirect.origin + unsupportedResourceRedirect.pathname, "http://127.0.0.1:43123/callback");
      assert.equal(unsupportedResourceRedirect.searchParams.get("error"), "invalid_target",
        "the authorization server rejects an unsupported resource indicator before issuing an interaction");

      const issueCode = async (clientId: string, clientRecordId: string, scopes: string[]) => {
        const client = await provider.Client.find(clientId);
        assert.ok(client);
        const grant = new provider.Grant({ accountId: "1", client });
        grant.resources = { [resourceUri]: scopes.join(" ") };
        const grantId = await grant.save();
        await persistence.withClientMutationLock(clientRecordId, () => persistence.saveGrantLocked(clientRecordId, grantId, scopes));
        const verifier = randomBytes(32).toString("base64url");
        const authorizationCode = new provider.AuthorizationCode({
          accountId: "1", client, grantId, redirectUri: "http://127.0.0.1:43123/callback",
          authTime: Math.floor(Date.now() / 1000), acr: "urn:auray:owner-mfa", amr: ["pwd", "otp"],
          codeChallenge: createHash("sha256").update(verifier).digest("base64url"), codeChallengeMethod: "S256",
          resource: resourceUri, scope: scopes.join(" "),
        });
        return { grantId, verifier, code: await authorizationCode.save() };
      };
      const redeemCode = (clientId: string, code: string, verifier: string) => postToken({
        grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier,
        redirect_uri: "http://127.0.0.1:43123/callback", resource: resourceUri,
      });

      // Exercise durable action claiming against PostgreSQL, including a competing request
      // on a separate connection. A mock cannot establish the row/advisory-lock behavior.
      const actionClient = await register("Action execution concurrency client");
      const actionTokenScopes = ["catalogue:write", "actions:delegate"];
      const actionAuthorization = await issueCode(actionClient.clientId, actionClient.recordId, actionTokenScopes);
      const actionTokenResponse = await redeemCode(actionClient.clientId, actionAuthorization.code, actionAuthorization.verifier);
      assert.equal(actionTokenResponse.response.status, 200, JSON.stringify(actionTokenResponse.body));
      const previousWriteGate = await persistence.writeGateState();
      await persistence.setOwnerWriteGate(true, 1);
      const productId = randomUUID();
      const arguments_ = { id: productId, expectedRevision: 1, patch: { name: "Approved title" } };
      const requiredScopes = [...MCP_WRITE_CAPABILITIES.update_product_content.requiredScopes];
      const authorization = await persistence.actionAuthorizationSnapshot(actionClient.recordId, actionClient.clientId, requiredScopes);
      assert.ok(authorization, "a live OAuth grant and enabled owner gates authorize a stored proposal");
      const { action } = await persistence.createActionProposal({
        ownerAdminId: authorization.ownerAdminId,
        integrationId: actionClient.recordId,
        oauthClientId: actionClient.clientId,
        capability: "update_product_content",
        schemaVersion: 1,
        normalizedArguments: arguments_,
        requestDigest: mcpWriteOperationIdentity("update_product_content", arguments_),
        idempotencyKey: `integration-${randomUUID()}`,
        operationTarget: `product:${productId}`,
        expectedState: { revision: 1 },
        requiredScopes,
        grantVersion: authorization.grantVersion,
        ownerAccessGeneration: authorization.ownerAccessGeneration,
        writeGateGeneration: authorization.writeGateGeneration,
        risk: "sensitive",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      await persistence.decideAction(action.id, 1, "approved", {
        method: "fresh_password_totp",
        verifiedAt: new Date().toISOString(),
      });
      const executionIdentity = {
        actionId: action.id,
        integrationId: actionClient.recordId,
        oauthClientId: actionClient.clientId,
        scopes: actionTokenScopes,
        accessTokenRecordId: oidcRecordLookupKey((actionTokenResponse.body as { access_token: string }).access_token),
        providerGrantId: actionAuthorization.grantId,
        providerGrantRecordId: oidcRecordLookupKey(actionAuthorization.grantId),
        resourceAudience: resourceUri,
      };
      const exactToken = (await pool.query<{ payload: Record<string, unknown>; expires_at: Date }>(
        "select payload,expires_at from mcp_oauth_records where model='AccessToken' and record_id=$1 and grant_id=$2",
        [executionIdentity.accessTokenRecordId, executionIdentity.providerGrantId],
      )).rows[0];
      assert.ok(exactToken, "the authenticated access token has its own persisted OAuth record");
      const siblingRecordId = oidcRecordLookupKey(`sibling-access-${randomUUID()}`);
      await pool.query(
        "insert into mcp_oauth_records(model,record_id,payload,grant_id,expires_at) values('AccessToken',$1,$2::jsonb,$3,clock_timestamp()+interval '5 minutes')",
        [siblingRecordId, JSON.stringify(exactToken.payload), executionIdentity.providerGrantId],
      );
      const tokenBinding = {
        accessTokenRecordId: executionIdentity.accessTokenRecordId,
        providerGrantId: executionIdentity.providerGrantId,
        providerGrantRecordId: executionIdentity.providerGrantRecordId,
        resourceAudience: executionIdentity.resourceAudience,
      };
      const assertExactTokenRejected = async () => {
        const client = await pool.connect();
        try {
          await client.query("begin");
          await assert.rejects(persistence.beginActionExecution({ kind: "postgres", handle: client }, executionIdentity),
            (error: unknown) => error instanceof Error && "getResponse" in error && (error as { getResponse(): { code?: string } }).getResponse().code === "MCP_ACTION_ACCESS_TOKEN_INVALID");
          await client.query("rollback");
        } catch (error) { await client.query("rollback").catch(() => undefined); throw error; }
        finally { client.release(); }
      };
      await pool.query("update mcp_oauth_records set expires_at=clock_timestamp()-interval '1 millisecond' where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId]);
      await assertExactTokenRejected();
      assert.ok((await pool.query("select 1 from mcp_oauth_records where model='AccessToken' and record_id=$1 and expires_at>clock_timestamp()", [siblingRecordId])).rowCount === 1,
        "a live sibling token in the grant cannot authorize an expired request token");
      await pool.query("update mcp_oauth_records set expires_at=$2 where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId, exactToken.expires_at]);
      const removedToken = await pool.query("delete from mcp_oauth_records where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId]);
      assert.equal(removedToken.rowCount, 1);
      await assertExactTokenRejected();
      assert.ok((await pool.query("select 1 from mcp_oauth_records where model='AccessToken' and record_id=$1 and expires_at>clock_timestamp()", [siblingRecordId])).rowCount === 1,
        "a live sibling token in the grant cannot authorize a revoked request token");
      await pool.query(
        "insert into mcp_oauth_records(model,record_id,payload,grant_id,expires_at) values('AccessToken',$1,$2::jsonb,$3,$4)",
        [executionIdentity.accessTokenRecordId, JSON.stringify(exactToken.payload), executionIdentity.providerGrantId, exactToken.expires_at],
      );
      await pool.query("delete from mcp_oauth_records where model='AccessToken' and record_id=$1", [siblingRecordId]);
      await pool.query(
        "insert into mcp_oauth_records(model,record_id,payload,grant_id,expires_at) values('AccessToken',$1,$2::jsonb,$3,clock_timestamp()+interval '5 minutes')",
        [siblingRecordId, JSON.stringify(exactToken.payload), executionIdentity.providerGrantId],
      );
      const delegatedArguments = { ...arguments_, patch: { name: "Delegated title" } };
      const delegatedRequiredScopes = ["catalogue:write", "actions:delegate"];
      const delegatedAuthorization = await persistence.actionAuthorizationSnapshot(actionClient.recordId, actionClient.clientId, delegatedRequiredScopes);
      assert.ok(delegatedAuthorization, "delegation scope must be present in the explicit live OAuth grant");
      const delegatedProposal = await persistence.createActionProposal({
        ownerAdminId: delegatedAuthorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: delegatedArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", delegatedArguments), idempotencyKey: `delegated-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes: delegatedRequiredScopes,
        grantVersion: delegatedAuthorization.grantVersion, ownerAccessGeneration: delegatedAuthorization.ownerAccessGeneration,
        writeGateGeneration: delegatedAuthorization.writeGateGeneration, risk: "sensitive", authorizationBasis: "integration_delegated",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      const delegatedClaimClient = await pool.connect();
      try {
        await delegatedClaimClient.query("begin");
        const claimed = await persistence.beginActionExecution({ kind: "postgres", handle: delegatedClaimClient }, { ...executionIdentity, actionId: delegatedProposal.action.id });
        assert.equal(claimed.status, "executing", "delegated acceptance claims the proposal before the transaction can commit");
        assert.equal(claimed.authorization_basis, "integration_delegated");
        assert.equal(claimed.approval_owner_admin_id, null, "delegated execution has no fabricated owner verification evidence");
        assert.equal(claimed.verification_evidence, null);
        await delegatedClaimClient.query("rollback");
      } catch (error) { await delegatedClaimClient.query("rollback").catch(() => undefined); throw error; }
      finally { delegatedClaimClient.release(); }
      const rejectWhileTokenChanges = async (invalidState: "expired" | "revoked") => {
        const proposal = await persistence.createActionProposal({
          ownerAdminId: delegatedAuthorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
          capability: "update_product_content", schemaVersion: 1, normalizedArguments: delegatedArguments,
          requestDigest: mcpWriteOperationIdentity("update_product_content", delegatedArguments), idempotencyKey: `reject-token-race-${randomUUID()}`,
          operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes: delegatedRequiredScopes,
          grantVersion: delegatedAuthorization.grantVersion, ownerAccessGeneration: delegatedAuthorization.ownerAccessGeneration,
          writeGateGeneration: delegatedAuthorization.writeGateGeneration, risk: "sensitive", authorizationBasis: "integration_delegated",
          expiresAt: new Date(Date.now() + 5 * 60_000),
        });
        const holder = await pool.connect();
        try {
          await holder.query("begin");
          await holder.query("select pg_advisory_xact_lock($1,hashtext($2))", [5_065_552, actionClient.recordId]);
          const rejection = persistence.rejectDelegatedAction(proposal.action.id, actionClient.recordId, actionClient.clientId, actionTokenScopes, tokenBinding);
          await waitForLockWaiters(pool, 1, "pg_advisory_xact_lock");
          if (invalidState === "expired") {
            await pool.query("update mcp_oauth_records set expires_at=clock_timestamp()-interval '1 millisecond' where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId]);
          } else {
            await pool.query("delete from mcp_oauth_records where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId]);
          }
          assert.equal((await pool.query("select 1 from mcp_oauth_records where model='AccessToken' and record_id=$1 and expires_at>clock_timestamp()", [siblingRecordId])).rowCount, 1,
            "a sibling bearer remains live while the exact request bearer is invalidated");
          await holder.query("commit");
          await assert.rejects(rejection, (error: unknown) => hasApiError(error, 409, "MCP_ACTION_ACCESS_TOKEN_INVALID"));
          assert.equal((await persistence.actionForExecution(proposal.action.id, actionClient.recordId, actionClient.clientId))?.status, "pending",
            "an expired or revoked request bearer cannot persist rejection after waiting for the client lock");
          assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event='rejected'", [proposal.action.id])).rows[0]!.count), 0);
        } finally {
          await holder.query("rollback").catch(() => undefined);
          holder.release();
          if (invalidState === "expired") {
            await pool.query("update mcp_oauth_records set expires_at=$2 where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId, exactToken.expires_at]);
          } else {
            await pool.query("insert into mcp_oauth_records(model,record_id,payload,grant_id,expires_at) values('AccessToken',$1,$2::jsonb,$3,$4)",
              [executionIdentity.accessTokenRecordId, JSON.stringify(exactToken.payload), executionIdentity.providerGrantId, exactToken.expires_at]);
          }
        }
      };
      await rejectWhileTokenChanges("expired");
      await rejectWhileTokenChanges("revoked");
      const staleProposal = await persistence.createActionProposal({
        ownerAdminId: delegatedAuthorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: delegatedArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", delegatedArguments), idempotencyKey: `stale-token-race-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes: delegatedRequiredScopes,
        grantVersion: delegatedAuthorization.grantVersion, ownerAccessGeneration: delegatedAuthorization.ownerAccessGeneration,
        writeGateGeneration: delegatedAuthorization.writeGateGeneration, risk: "sensitive", authorizationBasis: "integration_delegated",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      const staleHolder = await pool.connect();
      try {
        await staleHolder.query("begin");
        await staleHolder.query("select pg_advisory_xact_lock($1,hashtext($2))", [5_065_552, actionClient.recordId]);
        const staleAttempt = persistence.recordStaleClassificationFailure(staleProposal.action.id, {
          integrationId: actionClient.recordId, oauthClientId: actionClient.clientId, scopes: delegatedRequiredScopes, ...tokenBinding,
        }, "PRODUCT_REVISION_CONFLICT");
        await waitForLockWaiters(pool, 1, "pg_advisory_xact_lock");
        await pool.query("update mcp_oauth_records set expires_at=clock_timestamp()-interval '1 millisecond' where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId]);
        assert.equal((await pool.query("select 1 from mcp_oauth_records where model='AccessToken' and record_id=$1 and expires_at>clock_timestamp()", [siblingRecordId])).rowCount, 1,
          "the sibling token remains valid during the stale-classification authorization race");
        await staleHolder.query("commit");
        await assert.rejects(staleAttempt, (error: unknown) => hasApiError(error, 409, "MCP_ACTION_ACCESS_TOKEN_INVALID"));
        assert.equal((await persistence.actionForExecution(staleProposal.action.id, actionClient.recordId, actionClient.clientId))?.status, "pending",
          "a token that expires while classification waits cannot stale the proposal");
        assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event='stale'", [staleProposal.action.id])).rows[0]!.count), 0,
          "rejected stale classification leaves no integration-attributed lifecycle event");
      } finally {
        await staleHolder.query("rollback").catch(() => undefined);
        staleHolder.release();
        await pool.query("update mcp_oauth_records set expires_at=$2 where model='AccessToken' and record_id=$1", [executionIdentity.accessTokenRecordId, exactToken.expires_at]);
      }
      const delegatedRejected = await persistence.rejectDelegatedAction(delegatedProposal.action.id, actionClient.recordId, actionClient.clientId, actionTokenScopes, tokenBinding);
      assert.equal(delegatedRejected?.status, "rejected", "the same delegated integration can reject its own pending proposal by action ID");
      assert.equal(delegatedRejected?.authorization_basis, "integration_delegated", "delegated rejection preserves the original execution basis");
      assert.equal((await persistence.rejectDelegatedAction(delegatedProposal.action.id, actionClient.recordId, actionClient.clientId, actionTokenScopes, tokenBinding))?.status, "rejected",
        "repeated delegated rejection returns the same terminal outcome idempotently");
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and actor_type='integration' and details->>'decisionSource'='integration_request'", [delegatedProposal.action.id])).rows[0]!.count), 1,
        "integration rejection is distinguished from independently verified owner approval");

      const routineArguments = { ...arguments_, patch: { name: "Routine action cannot be owner-approved" } };
      const routineProposal = await persistence.createActionProposal({
        ownerAdminId: authorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: routineArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", routineArguments), idempotencyKey: `routine-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes,
        grantVersion: authorization.grantVersion, ownerAccessGeneration: authorization.ownerAccessGeneration,
        writeGateGeneration: authorization.writeGateGeneration, risk: "routine", authorizationBasis: "integration_scope",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      assert.equal((await persistence.pendingActions(authorization.ownerAdminId)).some((row) => row.id === routineProposal.action.id), false,
        "routine actions are excluded from the owner approval queue");
      await assert.rejects(persistence.decideAction(routineProposal.action.id, 1, "approved", { method: "fresh_password_totp", verifiedAt: new Date().toISOString() }),
        (error: unknown) => hasApiError(error, 409, "MCP_ACTION_APPROVAL_NOT_REQUIRED"));
      assert.equal((await persistence.actionForExecution(routineProposal.action.id, actionClient.recordId, actionClient.clientId))?.status, "pending",
        "a routine action remains in its automatic pending lifecycle after an attempted owner decision");

      const expiredDecisionProposal = await persistence.createActionProposal({
        ownerAdminId: authorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: arguments_,
        requestDigest: mcpWriteOperationIdentity("update_product_content", arguments_), idempotencyKey: `expired-decision-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes,
        grantVersion: authorization.grantVersion, ownerAccessGeneration: authorization.ownerAccessGeneration,
        writeGateGeneration: authorization.writeGateGeneration, risk: "sensitive", authorizationBasis: "owner_verified",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      await pool.query("update mcp_actions set expires_at=clock_timestamp()-interval '1 millisecond' where id=$1", [expiredDecisionProposal.action.id]);
      const expiredDecision = await persistence.decideAction(expiredDecisionProposal.action.id, 1, "approved", { method: "fresh_password_totp", verifiedAt: new Date().toISOString() });
      assert.equal(expiredDecision?.status, "expired", "an expired proposal returns its persisted terminal state");
      assert.equal(expiredDecision?.normalized_arguments, null);
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event='approved'", [expiredDecisionProposal.action.id])).rows[0]!.count), 0,
        "an expired proposal does not emit a successful owner approval event");
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event='expired'", [expiredDecisionProposal.action.id])).rows[0]!.count), 1);

      const expiredDelegatedProposal = await persistence.createActionProposal({
        ownerAdminId: delegatedAuthorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: delegatedArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", delegatedArguments), idempotencyKey: `expired-delegated-reject-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes: delegatedRequiredScopes,
        grantVersion: delegatedAuthorization.grantVersion, ownerAccessGeneration: delegatedAuthorization.ownerAccessGeneration,
        writeGateGeneration: delegatedAuthorization.writeGateGeneration, risk: "sensitive", authorizationBasis: "integration_delegated",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      await pool.query("update mcp_actions set expires_at=clock_timestamp()-interval '1 millisecond' where id=$1", [expiredDelegatedProposal.action.id]);
      assert.equal((await persistence.rejectDelegatedAction(expiredDelegatedProposal.action.id, actionClient.recordId, actionClient.clientId, actionTokenScopes, tokenBinding))?.status, "expired",
        "delegated rejection transitions an expired proposal to the terminal expired state");
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event='rejected'", [expiredDelegatedProposal.action.id])).rows[0]!.count), 0,
        "an expired proposal cannot receive a successful delegated rejection event");
      const reducedClient = await register("Delegation reduction client");
      const reducedAuthorization = await issueCode(reducedClient.clientId, reducedClient.recordId, delegatedRequiredScopes);
      const reducedToken = await redeemCode(reducedClient.clientId, reducedAuthorization.code, reducedAuthorization.verifier);
      const reducedSnapshot = await persistence.actionAuthorizationSnapshot(reducedClient.recordId, reducedClient.clientId, delegatedRequiredScopes);
      assert.ok(reducedSnapshot);
      const invalidatedProposal = await persistence.createActionProposal({
        ownerAdminId: reducedSnapshot.ownerAdminId, integrationId: reducedClient.recordId, oauthClientId: reducedClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: delegatedArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", delegatedArguments), idempotencyKey: `delegation-reduce-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes: delegatedRequiredScopes,
        grantVersion: reducedSnapshot.grantVersion, ownerAccessGeneration: reducedSnapshot.ownerAccessGeneration,
        writeGateGeneration: reducedSnapshot.writeGateGeneration, risk: "sensitive", authorizationBasis: "integration_delegated",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      const reducedGrant = await persistence.reduceGrantScopesLocked(reducedClient.recordId, ["catalogue:write"]);
      assert.ok(reducedGrant, "removing delegated authority is a valid scope reduction");
      assert.equal((await persistence.actionForExecution(invalidatedProposal.action.id, reducedClient.recordId, reducedClient.clientId))?.status, "revoked");
      assert.equal(await persistence.actionAuthorizationSnapshot(reducedClient.recordId, reducedClient.clientId, delegatedRequiredScopes), undefined,
        "the live reduced grant cannot authorize another delegated proposal");
      await persistence.saveGrantLocked(reducedClient.recordId, `reauthorized-${randomUUID()}`, delegatedRequiredScopes);
      assert.ok(await persistence.actionAuthorizationSnapshot(reducedClient.recordId, reducedClient.clientId, delegatedRequiredScopes),
        "fresh explicit consent can restore delegated authority for new proposals");
      assert.equal((await persistence.actionForExecution(invalidatedProposal.action.id, reducedClient.recordId, reducedClient.clientId))?.status, "revoked",
        "granting delegation again with a new OAuth grant does not resurrect a proposal from the prior authorization generation");
      assert.equal(reducedToken.response.status, 200);
      const raceKey = `mcp-race-${randomUUID()}`;
      const raceArguments = { categoryId: randomUUID(), slug: `mcp-replay-${randomUUID()}`, name: `MCP replay ${randomUUID()}` };
      const raceProposal = {
        ownerAdminId: authorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
        capability: "create_product_draft", schemaVersion: 1, normalizedArguments: raceArguments,
        requestDigest: mcpWriteOperationIdentity("create_product_draft", raceArguments), idempotencyKey: raceKey,
        operationTarget: "create_product_draft:new", expectedState: {}, requiredScopes: ["catalogue:write"],
        grantVersion: authorization.grantVersion, ownerAccessGeneration: authorization.ownerAccessGeneration,
        writeGateGeneration: authorization.writeGateGeneration, risk: "routine" as const, expiresAt: new Date(Date.now() + 60_000),
      };
      const concurrentReservations = await Promise.all([persistence.createActionProposal(raceProposal), persistence.createActionProposal(raceProposal)]);
      assert.equal(concurrentReservations.filter((entry) => !entry.replayed).length, 1, "a concurrent first submission reserves one durable idempotency action");
      assert.equal(concurrentReservations[0]!.action.id, concurrentReservations[1]!.action.id);
      const changedRaceArguments = { ...raceArguments, name: "Changed request" };
      await assert.rejects(persistence.createActionProposal({ ...raceProposal, normalizedArguments: changedRaceArguments, requestDigest: mcpWriteOperationIdentity("create_product_draft", changedRaceArguments) }),
        (error: unknown) => error instanceof Error && "getResponse" in error && (error as { getResponse(): { code?: string } }).getResponse().code === "MCP_ACTION_IDEMPOTENCY_CONFLICT");
      const reservedReplay = concurrentReservations[0]!.action;
      await pool.query("update mcp_actions set status='committed',outcome='committed',safe_result='{}'::jsonb,operation_target='product:removed-after-commit' where id=$1", [reservedReplay.id]);
      const durableReplay = await persistence.findActionByIdempotency(authorization.ownerAdminId, actionClient.recordId, actionClient.clientId, "create_product_draft", raceKey, raceProposal.requestDigest);
      assert.equal(durableReplay?.id, reservedReplay.id);
      assert.equal(durableReplay?.status, "committed", "durable replay remains available after the target-state snapshot changes");
      const createExpiredApproval = async (idempotencyKey: string) => {
        const expiredProposal = await persistence.createActionProposal({
          ownerAdminId: authorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
          capability: "update_product_content", schemaVersion: 1, normalizedArguments: arguments_,
          requestDigest: mcpWriteOperationIdentity("update_product_content", arguments_), idempotencyKey,
          operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes,
          grantVersion: authorization.grantVersion, ownerAccessGeneration: authorization.ownerAccessGeneration,
          writeGateGeneration: authorization.writeGateGeneration, risk: "sensitive", expiresAt: new Date(Date.now() + 60_000),
        });
        await persistence.decideAction(expiredProposal.action.id, 1, "approved", { method: "fresh_password_totp", verifiedAt: new Date().toISOString() });
        await pool.query("update mcp_actions set expires_at=clock_timestamp()-interval '1 millisecond' where id=$1", [expiredProposal.action.id]);
        return expiredProposal.action;
      };
      const expiredPoolAction = await createExpiredApproval(`expired-pool-${randomUUID()}`);
      const expiredPoolClient = await pool.connect();
      try {
        await expiredPoolClient.query("begin");
        await assert.rejects(persistence.beginActionExecution({ kind: "postgres", handle: expiredPoolClient }, { ...executionIdentity, actionId: expiredPoolAction.id }),
          (error: unknown) => error instanceof Error && "getResponse" in error && (error as { getResponse(): { code?: string } }).getResponse().code === "MCP_ACTION_EXPIRED");
        await expiredPoolClient.query("commit");
      } catch (error) { await expiredPoolClient.query("rollback").catch(() => undefined); throw error; }
      finally { expiredPoolClient.release(); }
      const expiredDrizzleAction = await createExpiredApproval(`expired-drizzle-${randomUUID()}`);
      await db.transaction(async (transaction) => {
        await assert.rejects(persistence.beginActionExecution({ kind: "drizzle", handle: transaction }, { ...executionIdentity, actionId: expiredDrizzleAction.id }),
          (error: unknown) => error instanceof Error && "getResponse" in error && (error as { getResponse(): { code?: string } }).getResponse().code === "MCP_ACTION_EXPIRED");
      });
      for (const expiredAction of [expiredPoolAction, expiredDrizzleAction]) {
        const savedExpired = await persistence.actionForExecution(expiredAction.id, actionClient.recordId, actionClient.clientId);
        assert.equal(savedExpired?.status, "approved", "failed transaction acceptance cannot persist an execution claim or outcome");
        assert.equal(savedExpired?.safe_result, null);
        assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event in ('execution_started','committed')", [expiredAction.id])).rows[0]!.count), 0,
          "expired approval produces neither an execution event nor a committed result through either transaction adapter");
      }
      const expireWhileWaiting = async (adapterKind: "postgres" | "drizzle") => {
        const waitingProposal = await persistence.createActionProposal({
          ownerAdminId: authorization.ownerAdminId, integrationId: actionClient.recordId, oauthClientId: actionClient.clientId,
          capability: "update_product_content", schemaVersion: 1, normalizedArguments: arguments_,
          requestDigest: mcpWriteOperationIdentity("update_product_content", arguments_), idempotencyKey: `expiry-wait-${adapterKind}-${randomUUID()}`,
          operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes,
          grantVersion: authorization.grantVersion, ownerAccessGeneration: authorization.ownerAccessGeneration,
          writeGateGeneration: authorization.writeGateGeneration, risk: "sensitive", expiresAt: new Date(Date.now() + 60_000),
        });
        await persistence.decideAction(waitingProposal.action.id, 1, "approved", { method: "fresh_password_totp", verifiedAt: new Date().toISOString() });
        const lockHolder = await pool.connect();
        let lockState: "unknown" | "owned" | "released" = "unknown";
        const executeClaim = async () => {
          if (adapterKind === "drizzle") {
            await db.transaction(async (transaction) => {
              await persistence.beginActionExecution({ kind: "drizzle", handle: transaction }, { ...executionIdentity, actionId: waitingProposal.action.id });
            });
            return;
          }
          const client = await pool.connect();
          try {
            await client.query("begin");
            await persistence.beginActionExecution({ kind: "postgres", handle: client }, { ...executionIdentity, actionId: waitingProposal.action.id });
            await client.query("commit");
          } catch (error) { await client.query("rollback").catch(() => undefined); throw error; }
          finally { client.release(); }
        };
        let claim: Promise<void> | undefined;
        try {
          await lockHolder.query("select pg_advisory_lock($1,hashtext($2))", [5_065_552, actionClient.recordId]);
          lockState = "owned";
          claim = executeClaim();
          await waitForAdvisoryLockWaiters(pool, 1);
          await pool.query("update mcp_actions set expires_at=clock_timestamp()-interval '1 millisecond' where id=$1", [waitingProposal.action.id]);
        } finally {
          if (lockState === "owned") {
            try {
              const unlocked = await lockHolder.query<{ pg_advisory_unlock: boolean }>("select pg_advisory_unlock($1,hashtext($2))", [5_065_552, actionClient.recordId]);
              lockState = unlocked.rows[0]?.pg_advisory_unlock === true ? "released" : "unknown";
            } catch { lockState = "unknown"; }
          }
          lockHolder.release(lockState === "unknown");
        }
        assert.ok(claim, "the expiry race started only after acquiring the advisory lock");
        await assert.rejects(claim, (error: unknown) => error instanceof Error && "getResponse" in error && (error as { getResponse(): { code?: string } }).getResponse().code === "MCP_ACTION_EXPIRED");
        const saved = await persistence.actionForExecution(waitingProposal.action.id, actionClient.recordId, actionClient.clientId);
        assert.equal(saved?.status, "approved");
        assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event in ('execution_started','committed')", [waitingProposal.action.id])).rows[0]!.count), 0);
      };
      await expireWhileWaiting("postgres");
      await expireWhileWaiting("drizzle");
      const firstExecution = await pool.connect();
      const competingExecution = await pool.connect();
      let completedAction: Awaited<ReturnType<typeof persistence.beginActionExecution>> | undefined;
      try {
        await firstExecution.query("begin");
        completedAction = await persistence.beginActionExecution({ kind: "postgres", handle: firstExecution }, executionIdentity);
        await competingExecution.query("begin");
        const duplicate = persistence.beginActionExecution({ kind: "postgres", handle: competingExecution }, executionIdentity);
        await waitForAdvisoryLockWaiters(pool, 1);
        const providerRevocation = adapter("AccessToken").revokeByGrantId(actionAuthorization.grantId);
        await waitForLockWaiters(pool, 1, "delete from mcp_oauth_records where grant_id");
        await persistence.completeActionExecution({ kind: "postgres", handle: firstExecution }, completedAction, { productId, status: "updated" }, executionIdentity);
        await firstExecution.query("commit");
        await providerRevocation;
        await assert.rejects(duplicate);
        await competingExecution.query("rollback");
        await persistence.revokeProviderGrant(actionAuthorization.grantId);
      } catch (error) {
        await firstExecution.query("rollback").catch(() => undefined);
        await competingExecution.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        firstExecution.release();
        competingExecution.release();
        await persistence.setOwnerWriteGate(previousWriteGate.enabled, 1);
      }
      const committedAction = await persistence.actionForExecution(action.id, actionClient.recordId, actionClient.clientId);
      assert.equal(committedAction?.status, "committed", "only the transaction that claimed the action can commit it");
      assert.deepEqual(committedAction?.safe_result, { productId, status: "updated" });
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_action_events where action_id=$1 and event='committed'", [action.id])).rows[0]!.count), 1,
        "a repeated execution request cannot add a second committed event");
      const lifecycle = await pool.query<{ event: string; created_at: Date; timestamp_matches_action: boolean }>(
        `select e.event,e.created_at,e.created_at=case e.event when 'execution_started' then a.execution_started_at else a.execution_finished_at end as timestamp_matches_action
         from mcp_action_events e join mcp_actions a on a.id=e.action_id
         where e.action_id=$1 and e.event in ('execution_started','committed')`, [action.id],
      );
      const startedEvent = lifecycle.rows.find((row) => row.event === "execution_started");
      const committedEvent = lifecycle.rows.find((row) => row.event === "committed");
      assert.equal(startedEvent?.timestamp_matches_action, true);
      assert.equal(committedEvent?.timestamp_matches_action, true);
      await pool.query("update mcp_action_events set created_at=(select created_at from mcp_action_events where action_id=$1 and event='committed') where action_id=$1 and event='execution_started'", [action.id]);
      const tiedTimestamps = await pool.query<{ tied: boolean }>(
        `select (select created_at from mcp_action_events where action_id=$1 and event='committed') =
          (select created_at from mcp_action_events where action_id=$1 and event='execution_started') as tied`, [action.id],
      );
      assert.equal(tiedTimestamps.rows[0]?.tied, true, "the lifecycle events have exactly equal PostgreSQL timestamps before the ordering assertion");
      const boundedActivity = await persistence.ownerActionActivity(1, 100);
      const relatedActivity = boundedActivity.filter((row) => row.details.actionId === action.id);
      const committedIndex = relatedActivity.findIndex((row) => row.action === "committed");
      const startedIndex = relatedActivity.findIndex((row) => row.action === "execution_started");
      assert.ok(committedIndex >= 0, "the bounded owner activity response includes the committed event");
      assert.ok(startedIndex >= 0, "the bounded owner activity response includes the execution_started event");
      assert.ok(committedIndex < startedIndex,
        "when occurrence timestamps tie, the bounded owner activity feed puts the completion event before the earlier start event");

      await persistence.setOwnerWriteGate(true, 1);
      const revokedFirstClient = await register("Revocation-before-execution client");
      const revokedFirstAuthorization = await issueCode(revokedFirstClient.clientId, revokedFirstClient.recordId, ["catalogue:write"]);
      const revokedFirstTokenResponse = await redeemCode(revokedFirstClient.clientId, revokedFirstAuthorization.code, revokedFirstAuthorization.verifier);
      assert.equal(revokedFirstTokenResponse.response.status, 200, JSON.stringify(revokedFirstTokenResponse.body));
      const revokedFirstSnapshot = await persistence.actionAuthorizationSnapshot(revokedFirstClient.recordId, revokedFirstClient.clientId, requiredScopes);
      assert.ok(revokedFirstSnapshot);
      const revokedFirstArguments = { id: randomUUID(), expectedRevision: 1, patch: { name: "Must not execute" } };
      const revokedFirstProposal = await persistence.createActionProposal({
        ownerAdminId: revokedFirstSnapshot.ownerAdminId,
        integrationId: revokedFirstClient.recordId,
        oauthClientId: revokedFirstClient.clientId,
        capability: "update_product_content",
        schemaVersion: 1,
        normalizedArguments: revokedFirstArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", revokedFirstArguments),
        idempotencyKey: `integration-${randomUUID()}`,
        operationTarget: `product:${revokedFirstArguments.id}`,
        expectedState: { revision: 1 },
        requiredScopes,
        grantVersion: revokedFirstSnapshot.grantVersion,
        ownerAccessGeneration: revokedFirstSnapshot.ownerAccessGeneration,
        writeGateGeneration: revokedFirstSnapshot.writeGateGeneration,
        risk: "sensitive",
        expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      await persistence.decideAction(revokedFirstProposal.action.id, 1, "approved", {
        method: "fresh_password_totp",
        verifiedAt: new Date().toISOString(),
      });
      await adapter("AccessToken").revokeByGrantId(revokedFirstAuthorization.grantId);
      await persistence.revokeProviderGrant(revokedFirstAuthorization.grantId);
      const revokedFirstExecution = await pool.connect();
      try {
        await revokedFirstExecution.query("begin");
        await assert.rejects(persistence.beginActionExecution({ kind: "postgres", handle: revokedFirstExecution }, {
          actionId: revokedFirstProposal.action.id,
          integrationId: revokedFirstClient.recordId,
          oauthClientId: revokedFirstClient.clientId,
          scopes: requiredScopes,
          accessTokenRecordId: oidcRecordLookupKey((revokedFirstTokenResponse.body as { access_token: string }).access_token),
          providerGrantId: revokedFirstAuthorization.grantId,
          providerGrantRecordId: oidcRecordLookupKey(revokedFirstAuthorization.grantId),
          resourceAudience: resourceUri,
        }));
        await revokedFirstExecution.query("rollback");
      } finally {
        revokedFirstExecution.release();
        await persistence.setOwnerWriteGate(previousWriteGate.enabled, 1);
      }
      const revokedAction = await persistence.actionForExecution(revokedFirstProposal.action.id, revokedFirstClient.recordId, revokedFirstClient.clientId);
      assert.equal(revokedAction?.status, "revoked", "a provider grant revoked before execution invalidates the approved action");

      await persistence.setOwnerWriteGate(true, 1);
      const delayedRevokeClient = await register("Delayed old-grant revocation client");
      const delayedOldAuthorization = await issueCode(delayedRevokeClient.clientId, delayedRevokeClient.recordId, actionTokenScopes);
      const delayedOldSnapshot = await persistence.actionAuthorizationSnapshot(delayedRevokeClient.recordId, delayedRevokeClient.clientId, requiredScopes);
      assert.ok(delayedOldSnapshot);
      const delayedOldArguments = { ...arguments_, patch: { name: "Old consent proposal" } };
      const delayedOldProposal = await persistence.createActionProposal({
        ownerAdminId: delayedOldSnapshot.ownerAdminId, integrationId: delayedRevokeClient.recordId, oauthClientId: delayedRevokeClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: delayedOldArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", delayedOldArguments), idempotencyKey: `old-grant-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes,
        grantVersion: delayedOldSnapshot.grantVersion, ownerAccessGeneration: delayedOldSnapshot.ownerAccessGeneration,
        writeGateGeneration: delayedOldSnapshot.writeGateGeneration, risk: "sensitive", expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      const revocationAuditBefore = Number((await pool.query<{ count: string }>(
        "select count(*)::text as count from mcp_audit_events where client_record_id=$1 and action='authorization.provider_grant_revoked'", [delayedRevokeClient.recordId],
      )).rows[0]!.count);
      let delayedRevocation: Promise<void> | undefined;
      await persistence.withClientMutationLock(delayedRevokeClient.recordId, async () => {
        delayedRevocation = persistence.revokeProviderGrant(delayedOldAuthorization.grantId);
        await waitForLockWaiters(pool, 1, "pg_advisory_lock");
        const providerClient = await provider.Client.find(delayedRevokeClient.clientId);
        assert.ok(providerClient);
        const replacementGrant = new provider.Grant({ accountId: "1", client: providerClient });
        replacementGrant.resources = { [resourceUri]: actionTokenScopes.join(" ") };
        const replacementGrantId = await replacementGrant.save();
        await persistence.saveGrantLocked(delayedRevokeClient.recordId, replacementGrantId, actionTokenScopes);
      });
      assert.ok(delayedRevocation);
      await delayedRevocation;
      assert.equal((await persistence.actionForExecution(delayedOldProposal.action.id, delayedRevokeClient.recordId, delayedRevokeClient.clientId))?.status, "revoked",
        "renewed consent invalidates proposals tied to the previous grant generation");
      const replacementSnapshot = await persistence.actionAuthorizationSnapshot(delayedRevokeClient.recordId, delayedRevokeClient.clientId, requiredScopes);
      assert.ok(replacementSnapshot);
      const replacementArguments = { ...arguments_, patch: { name: "Replacement consent proposal" } };
      const replacementProposal = await persistence.createActionProposal({
        ownerAdminId: replacementSnapshot.ownerAdminId, integrationId: delayedRevokeClient.recordId, oauthClientId: delayedRevokeClient.clientId,
        capability: "update_product_content", schemaVersion: 1, normalizedArguments: replacementArguments,
        requestDigest: mcpWriteOperationIdentity("update_product_content", replacementArguments), idempotencyKey: `new-grant-${randomUUID()}`,
        operationTarget: `product:${productId}`, expectedState: { revision: 1 }, requiredScopes,
        grantVersion: replacementSnapshot.grantVersion, ownerAccessGeneration: replacementSnapshot.ownerAccessGeneration,
        writeGateGeneration: replacementSnapshot.writeGateGeneration, risk: "sensitive", expiresAt: new Date(Date.now() + 5 * 60_000),
      });
      assert.equal((await persistence.actionForExecution(replacementProposal.action.id, delayedRevokeClient.recordId, delayedRevokeClient.clientId))?.status, "pending",
        "a delayed callback for the old grant leaves an action authorized by replacement consent untouched");
      assert.equal(Number((await pool.query<{ count: string }>(
        "select count(*)::text as count from mcp_audit_events where client_record_id=$1 and action='authorization.provider_grant_revoked'", [delayedRevokeClient.recordId],
      )).rows[0]!.count), revocationAuditBefore, "a stale callback does not emit a misleading current-grant revocation audit");
      await persistence.setOwnerWriteGate(previousWriteGate.enabled, 1);

      const rotationClient = await register("Refresh rotation client");
      const firstAuthorization = await issueCode(rotationClient.clientId, rotationClient.recordId, ["mcp:diagnostic"]);
      const initialTokenResponse = await redeemCode(rotationClient.clientId, firstAuthorization.code, firstAuthorization.verifier);
      assert.equal(initialTokenResponse.response.status, 200, JSON.stringify(initialTokenResponse.body));
      const initialTokens = initialTokenResponse.body as { access_token: string; refresh_token: string };
      const consumedCode = await provider.AuthorizationCode.find(firstAuthorization.code);
      assert.equal(consumedCode?.consumed !== undefined, true, "authorization code consumption is persisted by the real PostgreSQL adapter");

      const rotatedResponse = await postToken({ grant_type: "refresh_token", client_id: rotationClient.clientId, refresh_token: initialTokens.refresh_token, resource: resourceUri });
      assert.equal(rotatedResponse.response.status, 200, JSON.stringify(rotatedResponse.body));
      const rotatedTokens = rotatedResponse.body as { access_token: string; refresh_token: string };
      assert.notEqual(rotatedTokens.refresh_token, initialTokens.refresh_token, "refresh rotates to a distinct token family member");
      assert.equal((await provider.RefreshToken.find(initialTokens.refresh_token))?.consumed !== undefined, true,
        "rotation persists the consumed state of the previous refresh token");
      assert.ok(await provider.RefreshToken.find(rotatedTokens.refresh_token), "the replacement refresh token is persisted");

      const reusedRefreshResponse = await postToken({ grant_type: "refresh_token", client_id: rotationClient.clientId, refresh_token: initialTokens.refresh_token, resource: resourceUri });
      assert.equal(reusedRefreshResponse.response.status, 400);
      assert.equal(reusedRefreshResponse.body.error, "invalid_grant", "reuse of a rotated refresh token is rejected");
      const revokeDeadline = Date.now() + 3_000;
      while (Date.now() < revokeDeadline && await persistence.grantScopes(rotationClient.recordId)) await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      assert.equal(await persistence.grantScopes(rotationClient.recordId), undefined,
        "provider reuse detection revokes Auray's durable grant as well as the provider grant");
      assert.equal(await provider.AccessToken.find(initialTokens.access_token), undefined);
      assert.equal(await provider.AccessToken.find(rotatedTokens.access_token), undefined,
        "reuse detection removes the full access-token family");
      assert.equal(await provider.RefreshToken.find(rotatedTokens.refresh_token), undefined,
        "reuse detection removes the replacement refresh token, so replay cannot leave the family usable");

      const replayClient = await register("Authorization code replay client");
      const replayAuthorization = await issueCode(replayClient.clientId, replayClient.recordId, ["mcp:diagnostic"]);
      const replayFirstResponse = await redeemCode(replayClient.clientId, replayAuthorization.code, replayAuthorization.verifier);
      assert.equal(replayFirstResponse.response.status, 200, JSON.stringify(replayFirstResponse.body));
      const replayedCode = await redeemCode(replayClient.clientId, replayAuthorization.code, replayAuthorization.verifier);
      assert.equal(replayedCode.response.status, 400);
      assert.equal(replayedCode.body.error, "invalid_grant", "a consumed authorization code cannot be exchanged twice");

      const scopeClient = await register("Scope reduction client");
      const scopeAuthorization = await issueCode(scopeClient.clientId, scopeClient.recordId, ["mcp:diagnostic", "analytics:read"]);
      const scopeTokensResponse = await redeemCode(scopeClient.clientId, scopeAuthorization.code, scopeAuthorization.verifier);
      assert.equal(scopeTokensResponse.response.status, 200, JSON.stringify(scopeTokensResponse.body));
      const scopeTokens = scopeTokensResponse.body as { access_token: string; refresh_token: string };
      await service.reduceScopes({ headers: {} } as never, scopeClient.recordId, ["mcp:diagnostic"]);
      const reducedProviderGrant = await provider.Grant.find(scopeAuthorization.grantId);
      assert.equal(reducedProviderGrant?.getResourceScope(resourceUri), "mcp:diagnostic");
      assert.deepEqual((await persistence.grantScopes(scopeClient.recordId))?.scopes, ["mcp:diagnostic"]);
      const oldAccessToken = await provider.AccessToken.find(scopeTokens.access_token);
      assert.equal(oldAccessToken?.scope?.split(" ").includes("analytics:read"), true);
      const narrowedAuthorization = await persistence.authorizeGrant(scopeAuthorization.grantId, scopeClient.clientId);
      assert.ok(narrowedAuthorization);
      assert.equal(oldAccessToken?.scope?.split(" ").every((scope) => narrowedAuthorization.scopes.includes(scope)), false,
        "an already-issued wider access token fails the live scope-subset check after reduction");

      const concurrentMutation = await Promise.allSettled([
        service.reduceScopes({ headers: {} } as never, scopeClient.recordId, ["mcp:diagnostic"]),
        service.revoke({ headers: {} } as never, scopeClient.recordId),
      ]);
      assert.ok(concurrentMutation.some((result) => result.status === "fulfilled"), "at least one serialized owner mutation completes");
      assert.equal(Number((await pool.query("select count(*)::int as count from mcp_audit_events where client_record_id=$1 and action='integration.revoked' and outcome='succeeded'", [scopeClient.recordId])).rows[0]!.count), 1,
        "explicit revocation and its audit event commit in the same mutation transaction");
      assert.equal(await persistence.authorizeGrant(scopeAuthorization.grantId, scopeClient.clientId), undefined,
        "concurrent scope reduction and revocation leave the integration revoked");
      assert.equal(await provider.AccessToken.find(scopeTokens.access_token), undefined,
        "revocation removes the existing PostgreSQL-backed access token");
      assert.equal(await provider.RefreshToken.find(scopeTokens.refresh_token), undefined,
        "revocation removes the existing PostgreSQL-backed refresh token");

      const failureClient = await register("Provider failure client");
      const failureAuthorization = await issueCode(failureClient.clientId, failureClient.recordId, ["mcp:diagnostic", "analytics:read"]);
      const failureTokensResponse = await redeemCode(failureClient.clientId, failureAuthorization.code, failureAuthorization.verifier);
      assert.equal(failureTokensResponse.response.status, 200, JSON.stringify(failureTokensResponse.body));
      const failureTokens = failureTokensResponse.body as { access_token: string };
      const grantAdapter = provider.Grant.adapter as unknown as { upsert: (...args: unknown[]) => Promise<void> };
      const originalUpsert = grantAdapter.upsert;
      grantAdapter.upsert = async () => { throw new Error("injected provider grant persistence failure"); };
      try {
        await assert.rejects(service.reduceScopes({ headers: {} } as never, failureClient.recordId, ["mcp:diagnostic"]));
      } finally {
        grantAdapter.upsert = originalUpsert;
      }
      assert.equal(await persistence.authorizeGrant(failureAuthorization.grantId, failureClient.clientId), undefined,
        "provider persistence failure after a scope restriction revokes the integration fail-closed");
      assert.equal(await provider.AccessToken.find(failureTokens.access_token), undefined,
        "provider failure cleanup makes the previous token unusable");

      const concurrentFailureClient = await register("Concurrent compensation client");
      const concurrentFailureAuthorization = await issueCode(concurrentFailureClient.clientId, concurrentFailureClient.recordId, ["mcp:diagnostic", "analytics:read"]);
      const originalConcurrentUpsert = grantAdapter.upsert;
      let signalStarted!: () => void;
      const providerSaveStarted = new Promise<void>((resolveStarted) => { signalStarted = resolveStarted; });
      let failProviderSave!: () => void;
      const providerSaveGate = new Promise<void>((resolveFailure) => { failProviderSave = resolveFailure; });
      grantAdapter.upsert = async () => { signalStarted(); await providerSaveGate; throw new Error("injected concurrent provider save failure"); };
      let waitingMutationSettled = false;
      const failedReduction = service.reduceScopes({ headers: {} } as never, concurrentFailureClient.recordId, ["mcp:diagnostic"]);
      try {
        await providerSaveStarted;
        const waitingMutation = service.reduceScopes({ headers: {} } as never, concurrentFailureClient.recordId, ["mcp:diagnostic"])
          .finally(() => { waitingMutationSettled = true; });
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        assert.equal(waitingMutationSettled, false, "a competing mutation remains blocked while compensation holds the client lock");
        failProviderSave();
        await assert.rejects(failedReduction);
        await assert.rejects(waitingMutation, "the waiting mutation sees the completed revocation instead of reporting success");
        assert.equal(await persistence.authorizeGrant(concurrentFailureAuthorization.grantId, concurrentFailureClient.clientId), undefined);
      } finally {
        failProviderSave();
        grantAdapter.upsert = originalConcurrentUpsert;
      }
    } finally {
      if (server) await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
      for (const clientId of clientIds) await adapter("Client").destroy(clientId).catch(() => undefined);
      for (const recordId of clientRecords) {
        await pool.query("delete from mcp_grants where client_id=$1", [recordId]).catch(() => undefined);
        await pool.query("delete from mcp_audit_events where client_record_id=$1", [recordId]).catch(() => undefined);
      }
      if (clientRecords.length) await pool.query("delete from mcp_clients where id=any($1::uuid[])", [clientRecords]).catch(() => undefined);
      if (orphanId) await adapter("Client").destroy(orphanId).catch(() => undefined);
      if (ownerSetting.rows[0]) await persistence.setOwnerAccess(wasEnabled, 1).catch(() => undefined);
      for (const key of envKeys) {
        const value = previousEnv[key];
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  await pool.query(`TRUNCATE TABLE
    active_policy, admin_account_security_challenges, admin_auth_challenges, admin_auth_rate_limits, admin_mfa_recovery_grants, admin_recovery_codes, admin_sessions, admin_users, audit_events, checkout_attempts, checkout_rate_limits,
    delivery_payment_events, delivery_quotes, email_delivery_events, email_outbox,
    guest_order_tokens, order_items, orders, payment_attempts, payment_events, payment_initiation_tokens,
    policy_drafts, policy_versions, product_categories, product_media, product_variants,
    products, provider_webhook_events, refund_attempts, refund_events, refund_requests,
    stock_reservations, store_settings, variant_stock CASCADE`);

  await context.test("inventory analytics use available stock, eligibility, stable ordering, and complete summary counts", async () => {
    const client = await pool.connect();
    const categoryId = randomUUID();
    const productId = "00000000-0000-4000-8000-000000000010";
    const secondProductId = "00000000-0000-4000-8000-000000000020";
    const variants = [
      { id: "00000000-0000-4000-8000-000000000001", productId, onHand: 2, reserved: 2, active: true },
      { id: "00000000-0000-4000-8000-000000000005", productId, onHand: 5, reserved: 2, active: true },
      { id: "00000000-0000-4000-8000-000000000003", productId, onHand: 5, reserved: 2, active: true },
      { id: "00000000-0000-4000-8000-000000000006", productId, onHand: 8, reserved: 2, active: true },
      { id: "00000000-0000-4000-8000-000000000007", productId, onHand: 0, reserved: 0, active: false },
      { id: "00000000-0000-4000-8000-000000000002", productId: secondProductId, onHand: 5, reserved: 2, active: true },
      { id: "00000000-0000-4000-8000-000000000004", productId: secondProductId, onHand: 5, reserved: 2, active: true },
    ];
    try {
      await client.query("begin");
      await client.query("insert into product_categories(id,slug,name) values($1,$2,'Inventory analytics')", [categoryId, `inventory-analytics-${randomUUID()}`]);
      await client.query("insert into products(id,category_id,slug,name,status,published_at) values($1,$2,$3,'Eligible analytics product','published',now())", [productId, categoryId, `inventory-analytics-${randomUUID()}`]);
      await client.query("insert into products(id,category_id,slug,name,status,published_at) values($1,$2,$3,'Second eligible analytics product','published',now())", [secondProductId, categoryId, `inventory-analytics-${randomUUID()}`]);
      const excluded = [
        { id: randomUUID(), slug: `draft-${randomUUID()}`, status: "draft", deletion: "active", archivedAt: null, publishedAt: null },
        { id: randomUUID(), slug: `archived-${randomUUID()}`, status: "archived", deletion: "active", archivedAt: new Date(), publishedAt: new Date() },
        { id: randomUUID(), slug: `deleted-${randomUUID()}`, status: "published", deletion: "deleting", archivedAt: null, publishedAt: new Date() },
      ];
      for (const product of excluded) {
        await client.query("insert into products(id,category_id,slug,name,status,deletion_state,archived_at,published_at) values($1,$2,$3,'Excluded analytics product',$4,$5,$6,$7)",
          [product.id, categoryId, product.slug, product.status, product.deletion, product.archivedAt, product.publishedAt]);
        const variantId = randomUUID();
        await client.query("insert into product_variants(id,product_id,sku,size,color,price_kobo) values($1,$2,$3,'M','Blue',100)", [variantId, product.id, `EXCLUDED-${variantId}`]);
        await client.query("insert into variant_stock(variant_id,on_hand,reserved) values($1,0,0)", [variantId]);
      }
      for (const [index, variant] of variants.entries()) {
        await client.query("insert into product_variants(id,product_id,sku,size,color,price_kobo,is_active) values($1,$2,$3,$4,'Blue',100,$5)",
          [variant.id, variant.productId, `INVENTORY-${index}`, `Size ${index}`, variant.active]);
        await client.query("insert into variant_stock(variant_id,on_hand,reserved) values($1,$2,$3)", [variant.id, variant.onHand, variant.reserved]);
      }
      const database = drizzle(client);
      const asOf = new Date("2026-12-15T12:00:00.000Z");
      const defaults = await queryInventoryAnalytics(database, { limit: 10, asOf });
      assert.equal(defaults.lowStockThreshold, 5, "an uninitialized settings row resolves to the default threshold");
      assert.equal(defaults.lowStockCount, 4);
      await client.query("insert into store_settings(id,business_name,low_stock_threshold) values(1,'Inventory test store',5)");
      const limited = await queryInventoryAnalytics(database, { limit: 4, asOf });
      assert.equal(limited.asOf, asOf.toISOString());
      assert.equal(limited.lowStockThreshold, 5);
      assert.equal(limited.outOfStockCount, 1);
      assert.equal(limited.lowStockCount, 4, "equal-quantity alerts span both variants and products");
      assert.deepEqual(limited.alerts.map((row) => [row.productId, row.variantId]), [
        [productId, variants[0]!.id],
        [productId, variants[2]!.id],
        [productId, variants[1]!.id],
        [secondProductId, variants[5]!.id],
      ], "limit cuts through equal quantities ordered by product ID, then variant ID");
      assert.deepEqual(limited.alerts.map((row) => [row.onHand, row.reserved, row.available, row.state]), [
        [2, 2, 0, "out_of_stock"],
        [5, 2, 3, "low_stock"],
        [5, 2, 3, "low_stock"],
        [5, 2, 3, "low_stock"],
      ]);
      await client.query("update store_settings set low_stock_threshold=3 where id=1");
      const configured = await queryInventoryAnalytics(database, { limit: 10, asOf });
      assert.equal(configured.lowStockThreshold, 3);
      assert.equal(configured.outOfStockCount, 1);
      assert.equal(configured.lowStockCount, 4);
      assert.deepEqual(configured.alerts.map((row) => row.variantId), [variants[0]!.id, variants[2]!.id, variants[1]!.id, variants[5]!.id, variants[6]!.id]);
      assert.equal((await queryInventoryAnalytics(database, { limit: 1, asOf })).lowStockCount, 4,
        "summary counts do not depend on the bounded result limit");
      assert.deepEqual((await queryInventoryAnalytics(database, { limit: 10, asOf })).alerts.map((row) => row.variantId), configured.alerts.map((row) => row.variantId));
      await assert.rejects(queryInventoryAnalytics(database, { limit: 11, asOf }), RangeError);
    } finally {
      await rollbackAndRelease(client);
    }
  });

  await context.test("admin order reads execute against migrated PostgreSQL and derive owner projections", async () => {
    const suffix = randomUUID();
    const referencePrefix = `AO-${suffix.slice(0, 8).toUpperCase()}`;
    let policyId: string | undefined;
    let categoryId: string | undefined;
    let productId: string | undefined;
    let variantId: string | undefined;
    const ownerId = 1;

    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("insert into admin_users(id,email,password_hash) values($1,$2,$3)", [ownerId, `${suffix}@admin.example.test`, "integration-test-password-hash"]);
      policyId = (await client.query<{ id: string }>(
        "insert into policy_versions(version_number,content,content_sha256) values($1,'integration policy',$2) returning id",
        [Math.floor(Date.now() / 1000), createHash("sha256").update(suffix).digest("hex")],
      )).rows[0]!.id;
      categoryId = (await client.query<{ id: string }>(
        "insert into product_categories(slug,name) values($1,'Admin order integration') returning id", [`admin-orders-${suffix}`],
      )).rows[0]!.id;
      productId = (await client.query<{ id: string }>(
        "insert into products(category_id,slug,name) values($1,$2,'Current product name') returning id", [categoryId, `admin-order-${suffix}`],
      )).rows[0]!.id;
      variantId = (await client.query<{ id: string }>(
        "insert into product_variants(product_id,sku,size,color,price_kobo) values($1,$2,'S','Current colour',1200) returning id",
        [productId, `ADMIN-${suffix.slice(0, 12)}`],
      )).rows[0]!.id;

      const createOrder = async (label: string, orderStatus: string, fulfilmentStatus = "unfulfilled") => {
        const checkoutId = (await client.query<{ id: string }>(
          "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'ordered',$2,1200) returning id",
          [`admin-orders:${suffix}:${label}`, policyId],
        )).rows[0]!.id;
        const reference = `${referencePrefix}-${label.toUpperCase()}`;
        const orderId = (await client.query<{ id: string }>(
          `insert into orders(checkout_attempt_id,order_reference,order_status,fulfilment_status,customer_name,customer_email,
             customer_phone,delivery_address,product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
           values($1,$2,$3,$4,$5,$6,'+2348012345678',$7::jsonb,1200,$8,'Accepted integration policy',clock_timestamp()) returning id`,
          [checkoutId, reference, orderStatus, fulfilmentStatus, `Customer ${referencePrefix}`, `${referencePrefix.toLowerCase()}@buyer.example.test`,
            JSON.stringify({ line1: "Private street 1", line2: null, city: "Lagos", state: "Lagos", postalCode: null, country: "NG" }), policyId],
        )).rows[0]!.id;
        return { id: orderId, reference };
      };
      const createPaymentAttempt = async (orderId: string, label: string, status: "pending" | "failed" | "succeeded") => {
        const key = `admin-orders:${suffix}:${label}`;
        const result = status === "succeeded"
          ? await client.query<{ id: string }>(
            `insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,provider_amount,
               provider_amount_paid,provider_currency,provider_amount_unit,provider_reference,provider_session_id,confirmed_at)
             values($1,$2,'bachs','succeeded',1200,'12.00','12.00','NGN','decimal_ngn',$3,$4,clock_timestamp()) returning id`,
            [orderId, key, `provider-ref-${label}`, `provider-session-${label}`],
          )
          : await client.query<{ id: string }>(
            `insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,provider_amount,provider_currency,provider_amount_unit)
             values($1,$2,'bachs',$3,1200,'12.00','NGN','decimal_ngn') returning id`,
            [orderId, key, status],
          );
        const id = result.rows[0]!.id;
        return id;
      };

      const pending = await createOrder("pending", "pending_payment");
      await createPaymentAttempt(pending.id, "pending-first", "failed");
      await createPaymentAttempt(pending.id, "pending-current", "pending");

      const paid = await createOrder("paid", "paid", "dispatched");
      const paidAttempt = await createPaymentAttempt(paid.id, "paid", "succeeded");
      await client.query(
        "insert into order_items(order_id,product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo,quantity,line_total_kobo) values($1,$2,$3,'Snapshot product name','SNAPSHOT-SKU','XS','Snapshot colour',1200,1,1200)",
        [paid.id, productId, variantId],
      );
      const quoteId = (await client.query<{ id: string }>(
        "insert into delivery_quotes(order_id,quoted_amount_kobo,status,quoted_by,accepted_at) values($1,500,'accepted',$2,clock_timestamp()) returning id",
        [paid.id, ownerId],
      )).rows[0]!.id;
      await client.query(
        "insert into delivery_payment_events(order_id,quote_id,status,recorded_by) values($1,$2,'paid',$3)", [paid.id, quoteId, ownerId],
      );
      await client.query("insert into audit_events(actor_admin_id,action,entity_type,entity_id,details) values($1,'orders.guest_created','order',$2,$3::jsonb)",
        [ownerId, paid.id, JSON.stringify({ orderReference: paid.reference, privateMarker: `never-return-${suffix}`, providerReference: `hidden-ref-${suffix}` })]);
      await client.query("insert into payment_events(payment_attempt_id,event_type,next_status) values($1,'collection.succeeded','succeeded')", [paidAttempt]);
      await client.query("update products set name='Mutated current product name' where id=$1", [productId]);
      await client.query("update product_variants set color='Mutated current colour' where id=$1", [variantId]);

      const partial = await createOrder("partial", "paid");
      const partialAttempt = await createPaymentAttempt(partial.id, "partial", "succeeded");
      await client.query("insert into refund_requests(payment_attempt_id,idempotency_key,amount_kobo,status,requested_by) values($1,$2,300,'succeeded',$3)",
        [partialAttempt, `admin-orders:${suffix}:partial-refund`, ownerId]);

      const refunded = await createOrder("refunded", "paid");
      const refundedAttempt = await createPaymentAttempt(refunded.id, "refunded", "succeeded");
      await client.query("insert into refund_requests(payment_attempt_id,idempotency_key,amount_kobo,status,requested_by) values($1,$2,1200,'succeeded',$3)",
        [refundedAttempt, `admin-orders:${suffix}:full-refund`, ownerId]);

      const refundPending = await createOrder("refund-pending", "paid");
      const refundPendingAttempt = await createPaymentAttempt(refundPending.id, "refund-pending-captured", "succeeded");
      await createPaymentAttempt(refundPending.id, "refund-pending-retry", "pending");
      await client.query("insert into refund_requests(payment_attempt_id,idempotency_key,amount_kobo,status,requested_by) values($1,$2,300,'pending',$3)",
        [refundPendingAttempt, `admin-orders:${suffix}:pending-refund`, ownerId]);

      const requoted = await createOrder("requoted", "paid");
      await createPaymentAttempt(requoted.id, "requoted", "succeeded");
      const acceptedQuoteId = (await client.query<{ id: string }>(
        "insert into delivery_quotes(order_id,quoted_amount_kobo,status,quoted_by,quoted_at,accepted_at) values($1,500,'accepted',$2,clock_timestamp()-interval '1 minute',clock_timestamp()) returning id",
        [requoted.id, ownerId],
      )).rows[0]!.id;
      await client.query("insert into delivery_payment_events(order_id,quote_id,status,recorded_by) values($1,$2,'paid',$3)", [requoted.id, acceptedQuoteId, ownerId]);
      await client.query("insert into delivery_quotes(order_id,quoted_amount_kobo,status,quoted_by,quoted_at) values($1,700,'quoted',$2,clock_timestamp())", [requoted.id, ownerId]);

      const service = new AdminOrdersService(client as unknown as Pool);
      const allFirstPage = await service.list({ q: referencePrefix, page: 1, pageSize: 2 });
      const allSecondPage = await service.list({ q: referencePrefix, page: 2, pageSize: 2 });
      const allThirdPage = await service.list({ q: referencePrefix, page: 3, pageSize: 2 });
      assert.equal(allFirstPage.total, 6);
      assert.deepEqual([allFirstPage.data.length, allSecondPage.data.length, allThirdPage.data.length], [2, 2, 2]);
      const allPages = [allFirstPage, allSecondPage, allThirdPage];
      assert.equal(new Set(allPages.flatMap((page) => page.data).map((order) => order.orderReference)).size, 6,
        "pages return distinct orders in a deterministic order");
      assert.equal(JSON.stringify(allPages).includes("+2348012345678"), false, "the owner list excludes phone numbers");
      assert.equal(JSON.stringify(allPages).includes("Private street 1"), false, "the owner list excludes delivery addresses");
      assert.equal(JSON.stringify(allPages).includes(`provider-ref-${suffix}`), false, "the owner list excludes provider references");

      for (const expected of ["pending", "paid", "partially_refunded", "refunded", "refund_pending"] as const) {
        const statusPage = await service.list({ q: referencePrefix, productPaymentStatus: expected, page: 1, pageSize: 10 });
        assert.equal(statusPage.total, expected === "paid" ? 2 : 1);
        assert.ok(statusPage.data.every((order) => order.productPaymentStatus === expected));
      }
      assert.equal((await service.list({ q: referencePrefix, orderStatus: "confirmed", page: 1, pageSize: 10 })).total, 5,
        "paid and refund-state orders map to confirmed while the pending checkout remains pending");
      assert.equal((await service.list({ q: "no-such-order-reference", page: 1, pageSize: 10 })).total, 0);

      const detail = await service.get(paid.reference);
      assert.equal(detail.productPaymentStatus, "paid");
      assert.equal(detail.fulfilmentStatus, "dispatched");
      assert.equal(detail.deliveryPaymentStatus, "paid");
      assert.equal(detail.customer.phone, "+2348012345678");
      assert.equal(detail.deliveryAddress.line1, "Private street 1");
      assert.equal(detail.items[0]?.productName, "Snapshot product name");
      assert.equal(detail.items[0]?.sku, "SNAPSHOT-SKU");
      assert.equal(detail.items[0]?.color, "Snapshot colour");
      assert.deepEqual(detail.history.map((event) => event.kind), ["order_created", "payment_updated"]);
      assert.equal(JSON.stringify(detail).includes(`never-return-${suffix}`), false, "detail returns fixed audit summaries, not raw audit JSON");
      assert.equal(JSON.stringify(detail).includes(`hidden-ref-${suffix}`), false, "detail excludes provider references");
      assert.equal(JSON.stringify(detail).includes("providerSessionId"), false);
      assert.equal((await service.get(requoted.reference)).deliveryPaymentStatus, "unpaid",
        "a delivery payment recorded against a superseded quote does not mark its replacement quote paid");
      await assert.rejects(service.get(`${referencePrefix}-MISSING`), (error: unknown) =>
        typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 404);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  await context.test("fulfilment queue executes its projection, mapping and counts against PostgreSQL", async () => {
    const suffix = randomUUID();
    const emptyQueue = await new AdminOrdersService(pool).fulfilmentQueue({ status: "unfulfilled", page: 1, pageSize: 20 });
    assert.deepEqual(emptyQueue, {
      data: [], total: 0,
      counts: { unfulfilled: 0, processing: 0, dispatched: 0, delivered: 0, returned: 0 },
    });
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("insert into admin_users(id,email,password_hash) values(1,$1,'integration-test-password-hash')", [`${suffix}@queue-admin.example.test`]);
      const policyId = (await client.query<{ id: string }>("insert into policy_versions(version_number,content,content_sha256) values($1,'queue policy',$2) returning id", [Math.floor(Date.now() / 1000), createHash("sha256").update(suffix).digest("hex")])).rows[0]!.id;
      const categoryId = (await client.query<{ id: string }>("insert into product_categories(slug,name) values($1,'Queue integration') returning id", [`queue-${suffix}`])).rows[0]!.id;
      const productId = (await client.query<{ id: string }>("insert into products(category_id,slug,name) values($1,$2,'Queue item') returning id", [categoryId, `queue-${suffix}`])).rows[0]!.id;
      const variantId = (await client.query<{ id: string }>("insert into product_variants(product_id,sku,size,color,price_kobo) values($1,$2,'M','Black',1200) returning id", [productId, `Q-${suffix.slice(0, 12)}`])).rows[0]!.id;
      const createOrder = async (label: string, orderStatus: string, fulfilmentStatus: string, paymentStatus: string, date: string, whatsapp: string | null = null) => {
        const checkoutId = (await client.query<{ id: string }>("insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'ordered',$2,1200) returning id", [`queue:${suffix}:${label}`, policyId])).rows[0]!.id;
        const reference = `FQ-${suffix.slice(0, 8).toUpperCase()}-${label.toUpperCase()}`;
        const id = (await client.query<{ id: string }>(`insert into orders(checkout_attempt_id,order_reference,order_status,fulfilment_status,customer_name,customer_email,customer_phone,customer_whatsapp,delivery_address,product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at,created_at)
          values($1,$2,$3,$4,$5,$6,'+2348012345678',$7,$8::jsonb,1200,$9,'Accepted queue policy',clock_timestamp(),$10::timestamptz) returning id`,
        [checkoutId, reference, orderStatus, fulfilmentStatus, `Customer ${label}`, `${label}@buyer.example.test`, whatsapp, JSON.stringify({ line1: "Private address", city: "Lagos", state: "Lagos", country: "NG" }), policyId, date])).rows[0]!.id;
        const attemptId = paymentStatus === "succeeded"
          ? (await client.query<{ id: string }>(`insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,provider_amount,provider_amount_paid,provider_currency,provider_amount_unit,conversion_basis,provider_reference,provider_session_id,confirmed_at)
              values($1,$2,'bachs','succeeded',1200,'12.00','12.00','NGN','decimal_ngn','{}'::jsonb,$3,$4,clock_timestamp()) returning id`, [id, `queue:${suffix}:${label}:attempt`, `ref-${label}`, `session-${label}`])).rows[0]!.id
          : (await client.query<{ id: string }>(`insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,provider_amount,provider_currency,provider_amount_unit,conversion_basis)
              values($1,$2,'bachs',$3,1200,'12.00','NGN','decimal_ngn','{}'::jsonb) returning id`, [id, `queue:${suffix}:${label}:attempt`, paymentStatus])).rows[0]!.id;
        return { id, reference, attemptId };
      };
      const older = await createOrder("older", "paid", "unfulfilled", "succeeded", "2026-11-01T00:00:00.000Z", "+2348012345001");
      await createOrder("middle", "paid", "unfulfilled", "succeeded", "2026-11-02T00:00:00.000Z");
      const newest = await createOrder("newest", "paid", "unfulfilled", "succeeded", "2026-11-03T00:00:00.000Z", "+2348012345002");
      const processing = await createOrder("processing", "paid", "unfulfilled", "succeeded", "2026-11-04T00:00:00.000Z");
      const dispatched = await createOrder("dispatched", "paid", "unfulfilled", "succeeded", "2026-11-05T00:00:00.000Z");
      const delivered = await createOrder("delivered", "paid", "unfulfilled", "succeeded", "2026-11-06T00:00:00.000Z");
      const returned = await createOrder("returned", "paid", "unfulfilled", "succeeded", "2026-11-07T00:00:00.000Z");
      const partial = await createOrder("partial", "paid", "unfulfilled", "succeeded", "2026-11-08T00:00:00.000Z");
      const refundPending = await createOrder("refund-pending", "paid", "unfulfilled", "succeeded", "2026-11-09T00:00:00.000Z");
      const unpaid = await createOrder("unpaid", "pending_payment", "unfulfilled", "pending", "2026-11-10T00:00:00.000Z");
      const failed = await createOrder("failed", "paid", "unfulfilled", "failed", "2026-11-11T00:00:00.000Z");
      const disputed = await createOrder("disputed", "paid", "unfulfilled", "disputed", "2026-11-12T00:00:00.000Z");
      const underpaid = await createOrder("underpaid", "paid", "unfulfilled", "underpaid", "2026-11-13T00:00:00.000Z");
      const paymentHeld = await createOrder("payment-held", "paid", "unfulfilled", "on_hold", "2026-11-14T00:00:00.000Z");
      const orderHeld = await createOrder("order-held", "on_hold", "unfulfilled", "succeeded", "2026-11-15T00:00:00.000Z");
      const outboundRefund = await createOrder("outbound-refund", "paid", "unfulfilled", "succeeded", "2026-11-16T00:00:00.000Z");
      const cancelled = await createOrder("cancelled", "cancelled", "unfulfilled", "failed", "2026-11-17T00:00:00.000Z");
      const tiedRecentA = await createOrder("recent-tied-a", "pending_payment", "unfulfilled", "pending", "2026-11-18T00:00:00.000Z");
      const tiedRecentB = await createOrder("recent-tied-b", "pending_payment", "unfulfilled", "pending", "2026-11-18T00:00:00.000Z");

      await client.query("insert into order_items(order_id,product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo,quantity,line_total_kobo) values($1,$2,$3,'Queue snapshot','QUEUE-1','M','Black',400,3,1200)", [newest.id, productId, variantId]);
      await client.query("insert into delivery_payment_events(order_id,status,recorded_by) values($1,'paid',1)", [newest.id]);
      const transactionClient = {
        query: async (sql: string, values?: unknown[]) => {
          if (sql === "begin") return client.query("savepoint fulfilment_queue_guard");
          if (sql === "commit") return client.query("release savepoint fulfilment_queue_guard");
          if (sql === "rollback") {
            await client.query("rollback to savepoint fulfilment_queue_guard");
            return client.query("release savepoint fulfilment_queue_guard");
          }
          return client.query(sql, values);
        },
        release: () => undefined,
      };
      const testPool = {
        connect: async () => transactionClient,
        query: (sql: string, values?: unknown[]) => client.query(sql, values),
      } as unknown as Pool;
      const fulfilment = new FulfilmentService(testPool);
      await fulfilment.transition(processing.reference, "processing", 1);
      await fulfilment.transition(dispatched.reference, "processing", 1);
      await fulfilment.transition(dispatched.reference, "dispatched", 1);
      for (const order of [delivered, returned, partial, refundPending]) {
        for (const stage of ["processing", "dispatched", "delivered"] as const) await fulfilment.transition(order.reference, stage, 1);
      }
      await client.query("insert into refund_requests(payment_attempt_id,idempotency_key,amount_kobo,status,requested_by) values($1,$2,1200,'succeeded',1),($3,$4,300,'succeeded',1),($5,$6,300,'pending',1),($7,$8,300,'requested',1)",
        [returned.attemptId, `queue:${suffix}:returned-refund`, partial.attemptId, `queue:${suffix}:partial-refund`, refundPending.attemptId, `queue:${suffix}:pending-refund`, outboundRefund.attemptId, `queue:${suffix}:outbound-refund`]);
      await fulfilment.transition(returned.reference, "returned", 1);
      for (const order of [unpaid, failed, disputed, underpaid, paymentHeld, orderHeld, outboundRefund]) {
        await assert.rejects(fulfilment.transition(order.reference, "processing", 1), undefined, `${order.reference} is rejected by the existing fulfilment guards`);
      }

      let executedSql = "";
      let executedValues: unknown[] = [];
      const observedPool = {
        ...testPool,
        query: (sql: string, values: unknown[]) => {
          executedSql = sql;
          executedValues = values;
          return client.query(sql, values);
        },
      } as unknown as Pool;
      const service = new AdminOrdersService(observedPool);
      const returnedPage = await service.fulfilmentQueue({ status: "returned", page: 1, pageSize: 10 });
      assert.equal(returnedPage.total, 1);
      assert.equal(returnedPage.data[0]?.productPaymentStatus, "refunded");
      assert.deepEqual(returnedPage.counts, { unfulfilled: 3, processing: 1, dispatched: 1, delivered: 3, returned: 1 });
      const operations = await new OperationsAnalyticsService(testPool).getCurrentOperations(new Date("2026-12-14T12:00:00.000Z"));
      assert.deepEqual({
        unfulfilled: operations.unfulfilled, processing: operations.processing,
        dispatched: operations.dispatched, delivered: operations.delivered, returned: operations.returned,
      }, returnedPage.counts, "analytics fulfilment counts exactly match the existing queue eligibility counts");
      assert.equal(operations.cancelled, 1, "cancelled orders are counted by order status separately from fulfilment stage");
      assert.equal(operations.pendingPayments, 3, "pending attempts are counted at order level through the shared payment-state projection");
      assert.equal(operations.failedPayments, 2);
      assert.equal(operations.pendingRefunds, 2, "requested and pending refund requests are visible; completed refunds are not pending");
      assert.equal(operations.paymentReviewOrders, 3, "disputed, underpaid and on-hold attempts count distinct orders");
      const recent = await new OperationsAnalyticsService(testPool).getRecentOrders(1, new Date("2026-12-14T12:00:00.000Z"));
      assert.equal(recent.data.length, 1);
      assert.equal(recent.data[0]?.orderReference, tiedRecentA.id > tiedRecentB.id ? tiedRecentA.reference : tiedRecentB.reference,
        "same-time recent orders are ordered by descending UUID after created_at");
      const recentPage = await new OperationsAnalyticsService(testPool).getRecentOrders(10, new Date("2026-12-14T12:00:00.000Z"));
      assert.equal(recentPage.data.length, 10);
      const cancelledRecent = recentPage.data.find(order => order.orderReference === cancelled.reference);
      assert.equal(cancelledRecent?.orderStatus, "cancelled", "cancelled orders remain present and keep their order classification");
      assert.equal(cancelledRecent?.paymentStatus, "failed", "recent payment labels use the shared payment-state projection");
      assert.deepEqual(Object.keys(recent.data[0] ?? {}).sort(), [
        "createdAt", "customerName", "fulfilmentStatus", "orderReference", "orderStatus", "paymentStatus", "productTotalKobo",
      ]);
      const first = await service.fulfilmentQueue({ status: "unfulfilled", page: 1, pageSize: 1 });
      const second = await service.fulfilmentQueue({ status: "unfulfilled", page: 2, pageSize: 1 });
      assert.equal(first.total, 3);
      assert.equal(first.data[0]?.orderReference, newest.reference);
      assert.equal(second.data[0]?.orderReference, "FQ-" + suffix.slice(0, 8).toUpperCase() + "-MIDDLE");
      assert.equal(first.data[0]?.createdAt, "2026-11-03T00:00:00.000Z");
      assert.equal(first.data[0]?.itemCount, 3);
      assert.equal(first.data[0]?.locality, "Lagos, Lagos, NG");
      assert.equal(first.data[0]?.deliveryPaymentStatus, "paid");
      assert.equal(first.data[0]?.customer.whatsapp, "+2348012345002");
      assert.equal(first.data[0]?.productPaymentStatus, "paid");
      assert.equal(first.data[0]?.productTotalKobo, 1200);
      const emptyPage = await service.fulfilmentQueue({ status: "unfulfilled", page: 10, pageSize: 1 });
      assert.deepEqual(emptyPage.data, []);
      assert.equal(emptyPage.total, 3);
      assert.doesNotMatch(JSON.stringify(first.data[0]), /Private address/);
      const statuses = ["unfulfilled", "processing", "dispatched", "delivered", "returned"] as const;
      const stages = [];
      for (const status of statuses) stages.push(await service.fulfilmentQueue({ status, page: 1, pageSize: 20 }));
      for (const result of stages) assert.ok(result.data.every(order => ![unpaid.reference, failed.reference, disputed.reference, underpaid.reference, paymentHeld.reference, orderHeld.reference, outboundRefund.reference].includes(order.orderReference)));
      await fulfilment.transition(older.reference, "processing", 1);
      assert.equal((await service.fulfilmentQueue({ status: "unfulfilled", page: 1, pageSize: 20 })).total, 2,
        "the queue count moves with the same state change accepted by the existing fulfilment service");
      const plan = await client.query(`explain (analyze,buffers,format json) ${executedSql}`, executedValues);
      assert.ok(Array.isArray(plan.rows[0]?.["QUERY PLAN"]), "PostgreSQL executes the bounded eligibility/count query plan on representative fixture rows");
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  const { rows: tables } = await pool.query<{ count: string }>(
    "select count(*)::text as count from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
  );
  assert.equal(Number(tables[0]?.count), 48, "expected all commerce, customer-order-access, customer-auth, admin-auth, media-recovery, MCP foundation and action tables in public schema");
  assert.ok((await pool.query("select to_regclass('public.customer_identities') as identity_table,to_regclass('public.customer_auth_challenges') as challenge_table,to_regclass('public.customer_sessions') as session_table,to_regclass('public.customer_auth_rate_limits') as limits_table")).rows[0]?.identity_table,
    "customer auth has separate identity, challenge, session and shared rate-limit tables");
  assert.ok((await pool.query("select to_regclass('public.admin_account_security_challenges') as table_name")).rows[0]!.table_name,
    "account-security challenges have a dedicated forward-migrated table");
  const businessSettingsColumns = await pool.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_schema='public' and table_name='store_settings'",
  );
  assert.ok(businessSettingsColumns.rows.some((column) => column.column_name === "whatsapp_url"));
  assert.ok(businessSettingsColumns.rows.some((column) => column.column_name === "version"));
  assert.ok(businessSettingsColumns.rows.some((column) => column.column_name === "created_at"));

  const previousMediaOrigin = process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN;
  process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = "https://media.example.test";
  const mediaKeySet: string[] = []; const mediaObjects = new Set<string>(); const mediaFences = new Set<string>(); let rejectMediaDelete = true; let failMediaDeleteKey: string | null = null; let failFenceKey: string | null = null;
  let nextMediaUploadGate: { started: () => void; completion: Promise<void> } | null = null;
  const mediaStorage: ObjectStorage = {
    uploadIfAbsent: async (object) => {
      mediaKeySet.push(object.key);
      const gate = nextMediaUploadGate; nextMediaUploadGate = null;
      if (gate) { gate.started(); await gate.completion; }
      if (mediaFences.has(object.key)) throw new ProviderError("R2", "terminal", false);
      mediaObjects.add(object.key);
    },
    putRecoveryFence: async (key) => { if (failFenceKey === key) { failFenceKey = null; throw new ProviderError("R2", "retryable", true); } mediaObjects.delete(key); mediaFences.add(key); },
    get: async (key) => ({ key, body: Buffer.alloc(0), contentType: "image/png" }),
    delete: async (key) => { mediaKeySet.push(`deleted:${key}`); if (rejectMediaDelete || key === failMediaDeleteKey) { if (key === failMediaDeleteKey) failMediaDeleteKey = null; throw new ProviderError("R2", "retryable", true); } mediaObjects.delete(key); },
  };
  const mediaCategoryId = randomUUID(); const mediaProductId = randomUUID();
  await pool.query("insert into product_categories(id,name,slug) values($1,'Media tests',$2)", [mediaCategoryId, `media-${mediaCategoryId}`]);
  await pool.query("insert into products(id,category_id,slug,name) values($1,$2,$3,'Media test product')", [mediaProductId, mediaCategoryId, `media-${mediaProductId}`]);
  const mediaService = new ProductMediaService(db as never, mediaStorage);
  const deletionCatalogue = new CatalogueService(db as never);
  let timeoutMediaProductId: string | null = null;
  try {
    const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 30, g: 50, b: 90 } } }).png().toBuffer();
    const uploadedMedia = await mediaService.upload(mediaProductId, { buffer: image, size: image.length, mimetype: "image/png" }, "Media test product front");
    const persistedMedia = await pool.query<{ storage_key: string; public_url: string; content_type: string; byte_size: number; storage_state: string }>("select storage_key,public_url,content_type,byte_size,storage_state from product_media where id=$1", [uploadedMedia.id]);
    assert.equal(persistedMedia.rows[0]?.storage_key, mediaKeySet[0]);
    assert.equal(persistedMedia.rows[0]?.public_url.startsWith("https://media.example.test/products/"), true);
    assert.equal(persistedMedia.rows[0]?.content_type, "image/png");
    assert.equal(Number(persistedMedia.rows[0]?.byte_size), image.length);
    assert.equal(persistedMedia.rows[0]?.storage_state, "ready");
    await assert.rejects(mediaService.delete(String(uploadedMedia.id)), ProviderError);
    assert.equal((await pool.query("select storage_state from product_media where id=$1", [uploadedMedia.id])).rows[0]?.storage_state, "deleting");
    rejectMediaDelete = false;
    assert.deepEqual(await mediaService.reconcilePending(), { scanned: 1, fenced: 0, deferred: 0, manualReview: 0 },
      "scheduled reconciliation retries a failed DELETE for a completed conditional upload");
    assert.equal((await pool.query("select id from product_media where id=$1", [uploadedMedia.id])).rowCount, 0);

    const strandedMediaId = randomUUID();
    const strandedKey = `products/${mediaProductId}/stranded-upload.webp`;
    await pool.query("insert into product_media(id,product_id,storage_key,public_url,alt_text,content_type,byte_size,sort_order,storage_state,upload_protocol) values($1,$2,$3,$4,'Stranded upload','image/webp',100,2,'uploading','conditional')", [strandedMediaId, mediaProductId, strandedKey, `https://media.example.test/${strandedKey}`]);
    await pool.query("insert into product_media_orphans(media_id,product_id,storage_key,upload_protocol,state) values($1,$2,$3,'conditional','uploading')", [strandedMediaId, mediaProductId, strandedKey]);
    mediaObjects.add(strandedKey);
    assert.equal((await mediaService.list(mediaProductId)).find((row) => row.id === strandedMediaId)?.uploadActive, true,
      "an uploading reservation stays active until recovery durably changes its state");
    failFenceKey = strandedKey;
    await assert.rejects(mediaService.delete(strandedMediaId), ProviderError,
      "fence failure leaves an abandoned upload available for retry");
    assert.equal((await pool.query("select storage_state from product_media where id=$1", [strandedMediaId])).rows[0]?.storage_state, "deleting");
    await mediaService.delete(strandedMediaId);
    assert.equal((await pool.query("select id from product_media where id=$1", [strandedMediaId])).rowCount, 0,
      "a stranded uploading row is fenced then removed after the recovery write succeeds");
    assert.equal(mediaObjects.has(strandedKey), false);
    assert.equal(mediaFences.has(strandedKey), true, "the tombstone remains as a durable remote fence");

    const staleClaimId = randomUUID(); const staleClaimKey = `products/${mediaProductId}/stale-claim.webp`;
    await pool.query("insert into product_media(id,product_id,storage_key,public_url,alt_text,content_type,byte_size,sort_order,storage_state,upload_protocol) values($1,$2,$3,$4,'Completed upload','image/webp',100,4,'ready','conditional')", [staleClaimId,mediaProductId,staleClaimKey,`https://media.example.test/${staleClaimKey}`]);
    await pool.query("insert into product_media_orphans(media_id,product_id,storage_key,upload_protocol,state) values($1,$2,$3,'conditional','pending')", [staleClaimId,mediaProductId,staleClaimKey]);
    let removedStaleClaim = false;
    const staleClaimDatabase = new Proxy(db as object, { get(target, property, receiver) {
      if (property === "execute") return async (query: Parameters<typeof db.execute>[0]) => {
        const result = await db.execute(query);
        const text = new PgDialect().sqlToQuery(query as never).sql;
        if (!removedStaleClaim && text.startsWith("select id,media_id as")) {
          removedStaleClaim = true;
          await pool.query("delete from product_media_orphans where media_id=$1", [staleClaimId]);
        }
        return result;
      };
      if (property === "transaction") return db.transaction.bind(db);
      return Reflect.get(target, property, receiver);
    } });
    const staleClaimService = new ProductMediaService(staleClaimDatabase as never, mediaStorage);
    assert.deepEqual(await staleClaimService.reconcilePending(), { scanned: 1, fenced: 0, deferred: 0, manualReview: 0 },
      "a stale candidate whose orphan disappears before claim cannot change media state");
    assert.equal((await pool.query("select storage_state from product_media where id=$1", [staleClaimId])).rows[0]?.storage_state, "ready");
    assert.equal(mediaFences.has(staleClaimKey), false, "a completed upload is not fenced after its orphan claim is lost");
    await pool.query("delete from product_media where id=$1", [staleClaimId]);

    const conditionalDeleteId = randomUUID(); const conditionalDeleteKey = `products/${mediaProductId}/conditional-delete-retry.webp`;
    await pool.query("insert into product_media(id,product_id,storage_key,public_url,alt_text,content_type,byte_size,sort_order,storage_state,upload_protocol) values($1,$2,$3,$4,'Retry image','image/webp',100,5,'deleting','conditional')", [conditionalDeleteId,mediaProductId,conditionalDeleteKey,`https://media.example.test/${conditionalDeleteKey}`]);
    mediaObjects.add(conditionalDeleteKey); failMediaDeleteKey = conditionalDeleteKey;
    assert.deepEqual(await mediaService.reconcilePending(), { scanned: 1, fenced: 0, deferred: 1, manualReview: 0 },
      "a failed normal image deletion stays automatically retryable, not legacy manual review");
    assert.deepEqual(await mediaService.reconcilePending(), { scanned: 1, fenced: 0, deferred: 0, manualReview: 0 });
    assert.equal((await pool.query("select id from product_media where id=$1", [conditionalDeleteId])).rowCount, 0);

    const legacyUploadId = randomUUID(); const legacyUploadKey = `products/${mediaProductId}/mixed-version-upload.webp`;
    await pool.query("insert into product_media(id,product_id,storage_key,public_url,alt_text,content_type,byte_size,sort_order,storage_state,upload_protocol) values($1,$2,$3,$4,'Old API upload','image/webp',100,6,'uploading','legacy')", [legacyUploadId,mediaProductId,legacyUploadKey,`https://media.example.test/${legacyUploadKey}`]);
    mediaObjects.add(legacyUploadKey);
    await assert.rejects(mediaService.delete(legacyUploadId), (error: unknown) =>
      typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
      "legacy uploads are never passed to an unsafe DELETE/fence retry path");
    assert.equal((await pool.query("select state from product_media_orphans where media_id=$1", [legacyUploadId])).rows[0]?.state, "manual_review");
    assert.equal((await pool.query("select storage_state from product_media where id=$1", [legacyUploadId])).rows[0]?.storage_state, "deleting");
    assert.equal(mediaObjects.has(legacyUploadKey), true, "an unresolved unconditional PUT is retained for operator evidence");
    await pool.query("delete from product_media_orphans where media_id=$1", [legacyUploadId]);
    await pool.query("delete from product_media where id=$1", [legacyUploadId]);

    const timeoutProductId = randomUUID(); timeoutMediaProductId = timeoutProductId;
    await pool.query("insert into products(id,category_id,slug,name) values($1,$2,$3,'Timed out media test')", [timeoutProductId, mediaCategoryId, `timeout-${timeoutProductId}`]);
    const originalConditionalPut = mediaStorage.uploadIfAbsent;
    mediaStorage.uploadIfAbsent = async (object) => { mediaObjects.add(object.key); failFenceKey = object.key; throw new ProviderError("R2", "retryable", true); };
    await assert.rejects(mediaService.upload(timeoutProductId, { buffer: image, size: image.length, mimetype: "image/png" }, "Timed out image"), ProviderError);
    mediaStorage.uploadIfAbsent = originalConditionalPut;
    const timeoutOrphan = (await pool.query<{ storage_key: string; state: string }>("select storage_key,state from product_media_orphans where product_id=$1", [timeoutProductId])).rows[0]!;
    assert.equal(timeoutOrphan.state, "pending", "timeout plus unconfirmed fence leaves durable cleanup pending");
    const restartedMediaService = new ProductMediaService(db as never, mediaStorage);
    assert.deepEqual(await restartedMediaService.reconcilePending(), { scanned: 1, fenced: 1, deferred: 0, manualReview: 0 }, "a fresh service instance completes the persisted recovery");
    assert.equal((await pool.query("select state from product_media_orphans where storage_key=$1", [timeoutOrphan.storage_key])).rows[0]?.state, "fenced");
    assert.equal(mediaFences.has(timeoutOrphan.storage_key), true);
    assert.deepEqual(await restartedMediaService.reconcilePending(), { scanned: 0, fenced: 0, deferred: 0, manualReview: 0 }, "repeat reconciliation preserves the durable fence without repeating cleanup");

    const deletingProductId = randomUUID();
    const deletingVariantId = randomUUID();
    const firstMediaId = "10000000-0000-4000-8000-000000000001";
    const secondMediaId = "10000000-0000-4000-8000-000000000002";
    const firstKey = `products/${deletingProductId}/first.png`;
    const secondKey = `products/${deletingProductId}/retry-db-failure.png`;
    await pool.query("insert into products(id,category_id,slug,name) values($1,$2,$3,'Deletion lifecycle product')", [deletingProductId, mediaCategoryId, `delete-${deletingProductId}`]);
    await pool.query("insert into product_variants(id,product_id,sku,size,color,price_kobo) values($1,$2,$3,'M','Olive',100)", [deletingVariantId, deletingProductId, `DELETE-${deletingVariantId}`]);
    await pool.query("insert into variant_stock(variant_id,on_hand,reserved) values($1,3,0)", [deletingVariantId]);
    await pool.query(
      "insert into product_media(id,product_id,storage_key,public_url,alt_text,content_type,byte_size,sort_order,storage_state,upload_protocol) values($1,$2,$3,$4,'First image','image/png',100,0,'ready','conditional'),($5,$2,$6,$7,'Second image','image/png',100,1,'ready','conditional')",
      [firstMediaId, deletingProductId, firstKey, `https://media.example.test/${firstKey}`, secondMediaId, secondKey, `https://media.example.test/${secondKey}`],
    );
    mediaObjects.add(firstKey); mediaObjects.add(secondKey);
    const failureFunction = `fail_media_delete_${deletingProductId.replaceAll("-", "")}`;
    const failureTrigger = `fail_media_delete_trigger_${deletingProductId.replaceAll("-", "")}`;
    await pool.query(`create function ${failureFunction}() returns trigger language plpgsql as $$ begin if old.storage_key like '%retry-db-failure.png' then raise exception 'simulated media row deletion failure'; end if; return old; end; $$`);
    await pool.query(`create trigger ${failureTrigger} before delete on product_media for each row execute function ${failureFunction}()`);
    try {
      let markUploadStarted!: () => void; let completeUpload!: () => void;
      const uploadStarted = new Promise<void>((resolve) => { markUploadStarted = resolve; });
      const uploadCompletion = new Promise<void>((resolve) => { completeUpload = resolve; });
      nextMediaUploadGate = { started: markUploadStarted, completion: uploadCompletion };
      const concurrentUpload = mediaService.upload(deletingProductId, { buffer: image, size: image.length, mimetype: "image/png" }, "Upload admitted before deletion");
      try {
        await uploadStarted;
        const inFlightMediaId = (await pool.query<{ id: string }>("select id from product_media where product_id=$1 and storage_state='uploading'", [deletingProductId])).rows[0]!.id;
        assert.equal((await mediaService.list(deletingProductId)).find((row) => row.id === inFlightMediaId)?.uploadActive, true,
          "the gallery reports a row as active while its upload transaction holds the per-upload fence");
        await assert.rejects(mediaService.delete(inFlightMediaId), (error: unknown) =>
          typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
          "an owner cannot recover a media row while its upload transaction still holds the per-upload fence");
        await assert.rejects(deletionCatalogue.prepareProductDeletion(deletingProductId, null), (error: unknown) =>
          typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
          "deletion cannot start while an upload is in flight");
      } finally {
        completeUpload();
        await concurrentUpload.catch(() => undefined);
      }
      const concurrentUploadResult = await concurrentUpload;
      await mediaService.delete(String(concurrentUploadResult.id));

      await deletionCatalogue.prepareProductDeletion(deletingProductId, null);
      assert.deepEqual((await pool.query("select status,deletion_state from products where id=$1", [deletingProductId])).rows[0], { status: "archived", deletion_state: "deleting" });
      assert.deepEqual((await pool.query("select actor_admin_id,details from audit_events where entity_type='product' and entity_id=$1 and action='catalog.product.deletion_started'", [deletingProductId])).rows, [{ actor_admin_id: null, details: { name: "Deletion lifecycle product", slug: `delete-${deletingProductId}` } }],
        "the deletion-start audit commits with the first deletion fence");
      await deletionCatalogue.prepareProductDeletion(deletingProductId, null);
      assert.equal((await pool.query("select count(*)::int as count from audit_events where entity_type='product' and entity_id=$1 and action='catalog.product.deletion_started'", [deletingProductId])).rows[0]?.count, 1,
        "retrying a fenced deletion does not duplicate its start audit");
      await assert.rejects(deletionCatalogue.adminVariantUpdate(deletingVariantId, { onHand: 2 }), (error: unknown) =>
        typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
        "stock changes are fenced once product deletion starts");
      await assert.rejects(deletionCatalogue.adminVariantCreate(deletingProductId, { sku: `BLOCKED-${deletingVariantId}`, size: "L", color: "Olive", priceKobo: 100 }), (error: unknown) =>
        typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
        "variant creation is fenced once product deletion starts");
      await assert.rejects(mediaService.upload(deletingProductId, { buffer: image, size: image.length, mimetype: "image/png" }, "Concurrent upload"), (error: unknown) =>
        typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
        "media upload is fenced once product deletion starts");

      failMediaDeleteKey = secondKey;
      await assert.rejects(mediaService.deleteForProduct(deletingProductId), ProviderError);
      assert.equal((await pool.query("select id from product_media where id=$1", [firstMediaId])).rowCount, 0,
        "completed image cleanup stays committed when a later image fails");
      assert.equal((await pool.query("select storage_state from product_media where id=$1", [secondMediaId])).rows[0]?.storage_state, "deleting");
      assert.equal(mediaObjects.has(firstKey), false);
      assert.equal(mediaObjects.has(secondKey), true);

      await assert.rejects(mediaService.deleteForProduct(deletingProductId), (error: unknown) =>
        error instanceof Error && error.cause instanceof Error && error.cause.message.includes("simulated media row deletion failure"));
      assert.equal(mediaObjects.has(secondKey), false, "the provider deletion succeeded before the database failure");
      assert.equal((await pool.query("select storage_state from product_media where id=$1", [secondMediaId])).rows[0]?.storage_state, "deleting",
        "the durable media row keeps the missing provider key available for retry");
      await assert.rejects(deletionCatalogue.finishProductDeletion(deletingProductId, null), (error: unknown) =>
        typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
        "product and stock rows remain until every media row is cleaned up");

      await pool.query(`drop trigger ${failureTrigger} on product_media`);
      await pool.query(`drop function ${failureFunction}()`);
      await mediaService.deleteForProduct(deletingProductId);
      await deletionCatalogue.finishProductDeletion(deletingProductId, null);
      assert.equal((await pool.query("select id from products where id=$1", [deletingProductId])).rowCount, 0);
      assert.equal((await pool.query("select id from product_variants where id=$1", [deletingVariantId])).rowCount, 0);
      assert.equal((await pool.query("select variant_id from variant_stock where variant_id=$1", [deletingVariantId])).rowCount, 0);
    } finally {
      await pool.query(`drop trigger if exists ${failureTrigger} on product_media`);
      await pool.query(`drop function if exists ${failureFunction}()`);
      await pool.query("delete from product_media where product_id=$1", [deletingProductId]);
      await pool.query("delete from variant_stock where variant_id=$1", [deletingVariantId]);
      await pool.query("delete from product_variants where id=$1", [deletingVariantId]);
      await pool.query("delete from products where id=$1", [deletingProductId]);
    }
  } finally {
    if (previousMediaOrigin === undefined) delete process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN;
    else process.env.PRODUCT_MEDIA_PUBLIC_ORIGIN = previousMediaOrigin;
    await pool.query("delete from product_media where product_id=$1", [mediaProductId]);
    if (timeoutMediaProductId) await pool.query("delete from products where id=$1", [timeoutMediaProductId]);
    await pool.query("delete from products where id=$1", [mediaProductId]);
    await pool.query("delete from product_categories where id=$1", [mediaCategoryId]);
  }

  const ownerPassword = "correct horse battery staple phrase";
  await pool.query(`create or replace function reject_admin_bootstrap_audit() returns trigger language plpgsql as $$ begin if new.action='admin.bootstrap_completed' then raise exception 'simulated bootstrap audit failure'; end if; return new; end; $$`);
  await pool.query("create trigger reject_admin_bootstrap_audit before insert on audit_events for each row execute function reject_admin_bootstrap_audit()");
  let failedBootstrap;
  try {
    failedBootstrap = runApiScript("setup/bootstrap-admin.ts", {
      DATABASE_URL: connectionString,
      ADMIN_BOOTSTRAP_EMAIL: "schema-test@example.invalid",
      ADMIN_BOOTSTRAP_PASSWORD: ownerPassword,
    });
  } finally {
    await pool.query("drop trigger reject_admin_bootstrap_audit on audit_events");
    await pool.query("drop function reject_admin_bootstrap_audit()");
  }
  assert.equal(failedBootstrap?.status, 1, "bootstrap audit failure aborts the CLI operation");
  assert.equal(Number((await pool.query("select count(*)::int as count from admin_users where id=1")).rows[0]!.count), 0,
    "bootstrap audit failure rolls back the owner insert");
  const bootstrap = runApiScript("setup/bootstrap-admin.ts", {
    DATABASE_URL: connectionString,
    ADMIN_BOOTSTRAP_EMAIL: "schema-test@example.invalid",
    ADMIN_BOOTSTRAP_PASSWORD: ownerPassword,
  });
  assert.equal(bootstrap.status, 0, "bootstrap initializes the singleton owner against the test database");
  const duplicateBootstrap = runApiScript("setup/bootstrap-admin.ts", {
    DATABASE_URL: connectionString,
    ADMIN_BOOTSTRAP_EMAIL: "another@example.invalid",
    ADMIN_BOOTSTRAP_PASSWORD: ownerPassword,
  });
  assert.equal(duplicateBootstrap.status, 1, "bootstrap refuses to replace an existing owner");
  assert.match(duplicateBootstrap.stderr, /already initialized/);
  const { rows: adminRows } = await pool.query<{ id: number; email: string }>(
    "select id,email from admin_users where id=1",
  );
  assert.equal(adminRows[0]!.email, "schema-test@example.invalid", "duplicate bootstrap leaves the existing owner intact");
  const adminId = adminRows[0]!.id;
  await context.test("admin login requires password plus non-replayed TOTP and recovery cannot issue a session directly", async (authContext) => {
    const encryptionKey = randomBytes(32).toString("base64url");
    const bffKey = randomBytes(32).toString("base64url");
    const clientId = randomBytes(32).toString("base64url");
    const env = {
      ADMIN_AUTH_ORIGIN: "https://admin.example.invalid",
      ADMIN_AUTH_ENCRYPTION_KEYS: JSON.stringify({ current: encryptionKey }),
      ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: "current",
      ADMIN_BFF_KEYS: JSON.stringify({ current: bffKey }),
      NODE_ENV: "test",
    } as NodeJS.ProcessEnv;
    const auth = new AdminAuthService(pool, env);
    await pool.query("update admin_users set password_hash=$1 where id=1", [await hashPassword(ownerPassword)]);
    const postRequest = (csrf?: string, origin = "https://admin.example.invalid", requestClientId = clientId) => ({
      method: "POST",
      headers: {
        origin,
        "x-auray-bff-key-id": "current",
        "x-auray-bff-key": bffKey,
        "x-auray-client-id": requestClientId,
        ...(csrf ? { "x-csrf-token": csrf } : {}),
      },
    });

    await pool.query(`create or replace function reject_admin_password_verified_audit() returns trigger language plpgsql as $$ begin if new.action='admin.password_verified' then raise exception 'simulated password challenge audit failure'; end if; return new; end; $$`);
    await pool.query("create trigger reject_admin_password_verified_audit before insert on audit_events for each row execute function reject_admin_password_verified_audit()");
    try {
      await assert.rejects(auth.login("schema-test@example.invalid", ownerPassword, postRequest()), /simulated password challenge audit failure/);
    } finally {
      await pool.query("drop trigger reject_admin_password_verified_audit on audit_events");
      await pool.query("drop function reject_admin_password_verified_audit()");
    }
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_auth_challenges")).rows[0]!.count), 0,
      "challenge creation rolls back when its audit event fails");
    await pool.query("delete from admin_auth_rate_limits");

    await pool.query("delete from admin_auth_rate_limits");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await assert.rejects(auth.login("throttle@example.invalid", "incorrect password phrase", postRequest()));
    }
    await assert.rejects(
      auth.login("throttle@example.invalid", "incorrect password phrase", postRequest()),
      (error: unknown) => typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 429,
      "the per-client database limiter blocks the sixth password attempt",
    );
    const rateLimitHashes = (await pool.query<{ bucket_hash: string }>("select bucket_hash from admin_auth_rate_limits")).rows.map((row) => row.bucket_hash);
    assert.equal(rateLimitHashes.length, 2, "the account and shared-peer buckets persist separately");
    assert.ok(rateLimitHashes.every((bucket) => bucket !== "throttle@example.invalid" && bucket !== "198.51.100.10"));
    await pool.query("delete from admin_auth_rate_limits");

    const blockedClientId = randomBytes(32).toString("base64url");
    for (let attempt = 0; attempt < 5; attempt += 1)
      await assert.rejects(auth.login("schema-test@example.invalid", "incorrect password phrase", postRequest(undefined, undefined, blockedClientId)));
    await assert.rejects(
      auth.login("schema-test@example.invalid", "incorrect password phrase", postRequest(undefined, undefined, blockedClientId)),
      (error: unknown) => typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 429,
      "a client cannot exceed its own password budget",
    );
    const independentClientId = randomBytes(32).toString("base64url");
    const independentClientLogin = await auth.login("schema-test@example.invalid", ownerPassword, postRequest(undefined, undefined, independentClientId)) as Record<string, unknown>;
    assert.equal(independentClientLogin.nextStep, "enroll", "one client's failed attempts do not lock out another BFF-authenticated client");
    await pool.query("delete from admin_auth_challenges");
    await pool.query("delete from admin_auth_rate_limits");

    await assert.rejects(auth.login("schema-test@example.invalid", "wrong password phrase", postRequest()));
    const enroll = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as {
      challengeToken: string; challengeCsrfToken: string; totpSecret: string; nextStep: string;
    };
    assert.equal(enroll.nextStep, "enroll");
    assert.ok(enroll.challengeToken && enroll.challengeCsrfToken && enroll.totpSecret);
    await assert.rejects(auth.completeChallenge(enroll.challengeToken, totpCode(enroll.totpSecret), postRequest("A".repeat(43))));
    assert.equal(Number((await pool.query("select attempts from admin_auth_challenges where token_hash=$1", [createHash("sha256").update(enroll.challengeToken).digest("hex")])).rows[0]!.attempts), 0,
      "a challenge-CSRF mismatch does not consume an MFA attempt");

    const expiresWhileLocked = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as {
      challengeToken: string; challengeCsrfToken: string; totpSecret: string;
    };
    const expiresWhileLockedHash = createHash("sha256").update(expiresWhileLocked.challengeToken).digest("hex");
    await pool.query("update admin_auth_challenges set expires_at=clock_timestamp()+interval '1 hour' where token_hash=$1", [expiresWhileLockedHash]);
    const lockClient = await pool.connect();
    await lockClient.query("begin");
    try {
      await lockClient.query("select id from admin_users where id=1 for update");
      const pendingAfterLock = auth.completeChallenge(expiresWhileLocked.challengeToken, totpCode(expiresWhileLocked.totpSecret), postRequest(expiresWhileLocked.challengeCsrfToken));
      await waitForLockWaiters(pool, 1, "from admin_users", 5_000);
      await pool.query("update admin_auth_challenges set expires_at=clock_timestamp() where token_hash=$1", [expiresWhileLockedHash]);
      await lockClient.query("commit");
      await assert.rejects(pendingAfterLock, /Unauthorized/, "a challenge that expires while waiting for the owner lock cannot be consumed");
    } catch (error) {
      await lockClient.query("rollback");
      throw error;
    } finally { lockClient.release(); }
    const wrongMfaRequest = postRequest(enroll.challengeCsrfToken);
    await assert.rejects(auth.completeChallenge(enroll.challengeToken, wrongTotpCode(enroll.totpSecret), wrongMfaRequest), (error: unknown) =>
      typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 401);
    assert.equal(Number((await pool.query("select attempts from admin_auth_challenges where token_hash=$1", [createHash("sha256").update(enroll.challengeToken).digest("hex")])).rows[0]!.attempts), 1,
      "failed MFA attempts commit despite the rejected request");

    const firstCode = totpCode(enroll.totpSecret);
    assert.notEqual(matchingTotpStep(enroll.totpSecret, firstCode), undefined);
    const enrolled = await auth.completeChallenge(enroll.challengeToken, firstCode, postRequest(enroll.challengeCsrfToken)) as {
      sessionToken: string; csrfToken: string; recoveryCodes: string[]; idleTimeoutSeconds: number;
    };
    assert.equal(enrolled.idleTimeoutSeconds, 12 * 60 * 60);
    assert.equal(enrolled.recoveryCodes.length, 10);
    assert.equal((await pool.query<{ matches: boolean }>(
      "select abs(extract(epoch from (expires_at-created_at))-43200)<2 as matches from admin_sessions where token_hash=$1",
      [createHash("sha256").update(enrolled.sessionToken).digest("hex")],
    )).rows[0]!.matches, true, "the database stores a twelve-hour initial idle expiry");
    assert.equal((await pool.query("select count(*)::int as count from admin_recovery_codes where used_at is null")).rows[0]!.count, 10);

    const readSession = { method: "GET", headers: { authorization: `Bearer ${enrolled.sessionToken}` } };
    const principal = await auth.authenticate(readSession, false);
    assert.equal(principal.adminId, adminId);
    const expiresBeforeCsrfFailure = (await pool.query("select expires_at from admin_sessions where token_hash=$1", [createHash("sha256").update(enrolled.sessionToken).digest("hex")])).rows[0]!.expires_at as Date;
    await assert.rejects(auth.authenticate({ method: "POST", headers: { authorization: `Bearer ${enrolled.sessionToken}`, origin: "https://attacker.example.invalid", "x-csrf-token": enrolled.csrfToken } }));
    await assert.rejects(auth.authenticate({ method: "POST", headers: { authorization: `Bearer ${enrolled.sessionToken}`, origin: "https://admin.example.invalid" } }));
    await assert.rejects(auth.authenticate({ method: "POST", headers: { authorization: `Bearer ${enrolled.sessionToken}`, origin: "https://admin.example.invalid", "x-csrf-token": "A".repeat(43) } }));
    const expiresAfterCsrfFailure = (await pool.query("select expires_at from admin_sessions where token_hash=$1", [createHash("sha256").update(enrolled.sessionToken).digest("hex")])).rows[0]!.expires_at as Date;
    assert.equal(expiresAfterCsrfFailure.getTime(), expiresBeforeCsrfFailure.getTime(), "failed CSRF must not refresh the session idle timeout");
    assert.equal((await auth.authenticate({ method: "POST", headers: { authorization: `Bearer ${enrolled.sessionToken}`, origin: "https://admin.example.invalid", "x-csrf-token": enrolled.csrfToken } })).adminId, adminId);
    const expiresAfterActivity = (await pool.query("select expires_at from admin_sessions where token_hash=$1", [createHash("sha256").update(enrolled.sessionToken).digest("hex")])).rows[0]!.expires_at as Date;
    assert.ok(expiresAfterActivity.getTime() > expiresBeforeCsrfFailure.getTime(), "valid authenticated activity slides the idle expiry");

    const secondLogin = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string; nextStep: string };
    assert.equal(secondLogin.nextStep, "verify");
    await assert.rejects(auth.completeChallenge(secondLogin.challengeToken, firstCode, postRequest(secondLogin.challengeCsrfToken)), /Unauthorized/);
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where revoked_at is null")).rows[0]!.count), 1,
      "a replayed TOTP cannot rotate or create sessions");
    const freshSecondLoginCode = totpCode(enroll.totpSecret, (Math.floor(Date.now() / 30_000) + 1) * 30_000 + 1_000);
    const secondSession = await auth.completeChallenge(secondLogin.challengeToken, freshSecondLoginCode, postRequest(secondLogin.challengeCsrfToken)) as { sessionToken: string };
    assert.ok(secondSession.sessionToken);
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where token_hash=$1 and revoked_at is not null", [createHash("sha256").update(enrolled.sessionToken).digest("hex")])).rows[0]!.count), 1,
      "a successful ordinary login revokes the previous session");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where revoked_at is null")).rows[0]!.count), 1);

    await pool.query("delete from admin_auth_rate_limits");
    const attemptBoundaryLogin = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const requestClientId = randomBytes(32).toString("base64url");
      await assert.rejects(auth.completeChallenge(attemptBoundaryLogin.challengeToken, wrongTotpCode(enroll.totpSecret), postRequest(attemptBoundaryLogin.challengeCsrfToken, "https://admin.example.invalid", requestClientId)), /Unauthorized/);
    }
    await assert.rejects(auth.completeChallenge(attemptBoundaryLogin.challengeToken, wrongTotpCode(enroll.totpSecret), postRequest(attemptBoundaryLogin.challengeCsrfToken, "https://admin.example.invalid", randomBytes(32).toString("base64url"))), /Unauthorized/,
      "the sixth MFA proof is rejected after the challenge reaches its five-attempt boundary");
    assert.equal(Number((await pool.query("select attempts from admin_auth_challenges where token_hash=$1", [createHash("sha256").update(attemptBoundaryLogin.challengeToken).digest("hex")])).rows[0]!.attempts), 5);

    const failedRecoveryLogin = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    let invalidRecoveryCode = randomBytes(16).toString("base64url");
    while ((await pool.query("select 1 from admin_recovery_codes where code_hash=$1", [createHash("sha256").update(invalidRecoveryCode).digest("hex")])).rowCount)
      invalidRecoveryCode = randomBytes(16).toString("base64url");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const requestClientId = randomBytes(32).toString("base64url");
      await assert.rejects(auth.completeRecovery(failedRecoveryLogin.challengeToken, invalidRecoveryCode, postRequest(failedRecoveryLogin.challengeCsrfToken, "https://admin.example.invalid", requestClientId)), /Unauthorized/);
    }
    await assert.rejects(auth.completeRecovery(failedRecoveryLogin.challengeToken, invalidRecoveryCode, postRequest(failedRecoveryLogin.challengeCsrfToken, "https://admin.example.invalid", randomBytes(32).toString("base64url"))), /Unauthorized/,
      "the sixth recovery proof is rejected after the challenge reaches its five-attempt boundary");
    assert.equal(Number((await pool.query("select attempts from admin_auth_challenges where token_hash=$1", [createHash("sha256").update(failedRecoveryLogin.challengeToken).digest("hex")])).rows[0]!.attempts), 5);

    const recoveryLogin = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    await pool.query("update admin_users set disabled_at=clock_timestamp() where id=1");
    await assert.rejects(auth.completeRecovery(recoveryLogin.challengeToken, enrolled.recoveryCodes[0]!, postRequest(recoveryLogin.challengeCsrfToken)));
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_recovery_codes where code_hash=$1 and used_at is null", [createHash("sha256").update(enrolled.recoveryCodes[0]!).digest("hex")])).rows[0]!.count), 1,
      "a disabled owner cannot consume a recovery code");
    await pool.query("update admin_users set disabled_at=null where id=1");
    const recovery = await auth.completeRecovery(recoveryLogin.challengeToken, enrolled.recoveryCodes[0]!, postRequest(recoveryLogin.challengeCsrfToken)) as {
      recoveryGrantToken: string; recoveryGrantCsrfToken: string; nextStep: string; sessionToken?: string;
    };
    assert.equal(recovery.nextStep, "recovery_enroll");
    assert.equal("sessionToken" in recovery, false, "recovery code starts restricted re-enrollment without privileged access");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_recovery_codes where used_at is null")).rows[0]!.count), 9,
      "unused recovery codes remain available if the grant is lost or expires");
    const firstGrantRequest = {
      method: "POST",
      headers: {
        ...postRequest(recovery.recoveryGrantCsrfToken).headers,
        authorization: `Recovery ${recovery.recoveryGrantToken}`,
      },
    };
    await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${recovery.recoveryGrantToken}` } }, false), /Unauthorized/,
      "a recovery grant cannot be used as a privileged session token");
    await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${recoveryLogin.challengeToken}` } }, false), /Unauthorized/,
      "a password challenge cannot be used as a privileged session token");
    const rotatedEncryptionKey = randomBytes(32).toString("base64url");
    env.ADMIN_AUTH_ENCRYPTION_KEYS = JSON.stringify({ rotated: rotatedEncryptionKey, current: encryptionKey });
    env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID = "rotated";
    const rotation = await auth.reencryptTotpSeeds();
    assert.equal(rotation.ownerSeedRotated, true);
    env.ADMIN_AUTH_ENCRYPTION_KEYS = JSON.stringify({ rotated: rotatedEncryptionKey });
    const firstGrantEnrollment = await auth.getRecoveryEnrollment(firstGrantRequest) as { totpSecret: string; requiresPasswordSetup: boolean; expiresInSeconds: number };
    assert.ok(firstGrantEnrollment.totpSecret, "a live recovery grant remains usable after old-key retirement");
    assert.ok(firstGrantEnrollment.expiresInSeconds > 0 && firstGrantEnrollment.expiresInSeconds <= 15 * 60, "enrollment returns only the remaining grant lifetime");
    assert.equal(firstGrantEnrollment.requiresPasswordSetup, false, "code-based authenticator recovery preserves the current password");
    await pool.query("update admin_mfa_recovery_grants set expires_at=clock_timestamp() where token_hash=$1", [createHash("sha256").update(recovery.recoveryGrantToken).digest("hex")]);
    await assert.rejects(auth.getRecoveryEnrollment(firstGrantRequest), /Unauthorized/, "recovery grant expiry is exclusive at the database boundary");
    await pool.query("delete from admin_auth_rate_limits");
    const passwordDuringRecovery = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as Record<string, unknown>;
    assert.equal(passwordDuringRecovery.nextStep, "recovery", "password alone cannot restart initial enrollment while MFA replacement is pending");
    assert.equal("totpSecret" in passwordDuringRecovery, false, "only a recovery grant can reveal the replacement authenticator seed");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where revoked_at is null")).rows[0]!.count), 0);
    await pool.query("delete from admin_auth_rate_limits");
    const recoveryChallengeA = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    const recoveryChallengeB = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    const competingRecovery = await Promise.allSettled([
      auth.completeRecovery(recoveryChallengeA.challengeToken, enrolled.recoveryCodes[1]!, postRequest(recoveryChallengeA.challengeCsrfToken)),
      auth.completeRecovery(recoveryChallengeB.challengeToken, enrolled.recoveryCodes[1]!, postRequest(recoveryChallengeB.challengeCsrfToken)),
    ]);
    assert.equal(competingRecovery.filter((entry) => entry.status === "fulfilled").length, 1, "one recovery code succeeds across independent challenges");
    assert.equal(competingRecovery.filter((entry) => entry.status === "rejected").length, 1);
    const replacementGrant = (competingRecovery.find((entry) => entry.status === "fulfilled") as PromiseFulfilledResult<Record<string, unknown>>).value as {
      recoveryGrantToken: string; recoveryGrantCsrfToken: string;
    };
    const recoveryRequest = {
      method: "POST",
      headers: {
        ...postRequest(replacementGrant.recoveryGrantCsrfToken).headers,
        authorization: `Recovery ${replacementGrant.recoveryGrantToken}`,
      },
    };
    await assert.rejects(auth.getRecoveryEnrollment({
      method: "POST",
      headers: { ...postRequest(recovery.recoveryGrantCsrfToken).headers, authorization: `Recovery ${recovery.recoveryGrantToken}` },
    }), /Unauthorized/, "a superseded grant cannot reveal its seed");
    const recoveryEnrollment = await auth.getRecoveryEnrollment(recoveryRequest) as { totpSecret: string };
    let activeTotpSecret = recoveryEnrollment.totpSecret;
    await pool.query(`create or replace function reject_admin_recovery_completion_audit() returns trigger language plpgsql as $$ begin if new.action='admin.mfa_recovery_completed' then raise exception 'simulated recovery audit failure'; end if; return new; end; $$`);
    await pool.query("create trigger reject_admin_recovery_completion_audit before insert on audit_events for each row execute function reject_admin_recovery_completion_audit()");
    try {
      await assert.rejects(auth.completeRecoveryEnrollment(totpCode(recoveryEnrollment.totpSecret), undefined, { ...recoveryRequest, method: "POST" }), /simulated recovery audit failure/);
    } finally {
      await pool.query("drop trigger reject_admin_recovery_completion_audit on audit_events");
      await pool.query("drop function reject_admin_recovery_completion_audit()");
    }
    assert.equal((await pool.query("select mfa_state from admin_users where id=1")).rows[0]!.mfa_state, "recovery_pending",
      "a failed completion audit rolls back the MFA state transition");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_mfa_recovery_grants where token_hash=$1 and consumed_at is null", [createHash("sha256").update(replacementGrant.recoveryGrantToken).digest("hex")])).rows[0]!.count), 1,
      "a failed completion audit keeps the grant reusable");
    await assert.rejects(auth.completeRecoveryEnrollment(
      totpCode(recoveryEnrollment.totpSecret), "unrequested password phrase",
      { ...recoveryRequest, method: "POST" },
    ), /Unauthorized/, "ordinary authenticator recovery cannot change the owner password");
    const reenrolled = await auth.completeRecoveryEnrollment(
      totpCode(recoveryEnrollment.totpSecret), undefined,
      { ...recoveryRequest, method: "POST" },
    ) as { sessionToken: string; csrfToken: string; recoveryCodes: string[] };
    await assert.rejects(auth.getRecoveryEnrollment(recoveryRequest), /Unauthorized/, "a confirmed grant cannot be reused");
    await assert.rejects(auth.completeRecoveryEnrollment(totpCode(recoveryEnrollment.totpSecret), undefined, { ...recoveryRequest, method: "POST" }), /Unauthorized/);

    const processEnvKeys = ["DATABASE_URL", "ADMIN_BFF_KEYS", "ADMIN_AUTH_ENCRYPTION_KEYS", "ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID", "ADMIN_AUTH_ORIGIN"] as const;
    const previousProcessEnv = new Map(processEnvKeys.map((key) => [key, process.env[key]]));
    process.env.DATABASE_URL = connectionString;
    process.env.ADMIN_BFF_KEYS = env.ADMIN_BFF_KEYS;
    process.env.ADMIN_AUTH_ENCRYPTION_KEYS = env.ADMIN_AUTH_ENCRYPTION_KEYS;
    process.env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID = env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID;
    process.env.ADMIN_AUTH_ORIGIN = env.ADMIN_AUTH_ORIGIN;
    const httpApp = await createApiApplication(AppModule);
    let confirmedHttpTotpSecret: string | undefined;
    try {
      await httpApp.listen(0, "127.0.0.1");
      const httpAddress = httpApp.getHttpServer().address() as AddressInfo;
      const httpBase = `http://127.0.0.1:${httpAddress.port}/v1`;
      const httpClientId = randomBytes(32).toString("base64url");
      const bffHeaders = {
        "x-auray-bff-key-id": "current",
        "x-auray-bff-key": bffKey,
        "x-auray-client-id": httpClientId,
        origin: "https://admin.example.invalid",
      };
      const httpLogin = await fetch(`${httpBase}/admin/auth/login`, {
        method: "POST",
        headers: { ...bffHeaders, "content-type": "application/json" },
        body: JSON.stringify({ email: "schema-test@example.invalid", password: ownerPassword }),
      });
      assert.equal(httpLogin.status, 201);
      const httpChallenge = await httpLogin.json() as { challengeToken: string; challengeCsrfToken: string; nextStep: string };
      assert.equal(httpChallenge.nextStep, "verify");
      assert.equal(httpLogin.headers.get("set-cookie"), null, "Nest never sets the browser session cookie");
      const httpVerify = await fetch(`${httpBase}/admin/auth/mfa/verify`, {
        method: "POST",
        headers: { ...bffHeaders, "content-type": "application/json", "x-csrf-token": httpChallenge.challengeCsrfToken },
        body: JSON.stringify({ challengeToken: httpChallenge.challengeToken, code: totpCode(recoveryEnrollment.totpSecret, (Math.floor(Date.now() / 30_000) + 1) * 30_000 + 1_000) }),
      });
      assert.equal(httpVerify.status, 201);
      const httpSession = await httpVerify.json() as { sessionToken: string; csrfToken: string };
      const sessionHeaders = { ...bffHeaders, authorization: `Bearer ${httpSession.sessionToken}` };
      assert.equal((await fetch(`${httpBase}/admin/auth/session`, { headers: sessionHeaders })).status, 200,
        "a completed MFA session passes the actual HTTP owner guard");
      const businessSettingsUrl = `${httpBase}/admin/settings/business`;
      const publicSettingsUrl = `${httpBase}/store-info`;
      const uninitializedPublicSettings = await fetch(publicSettingsUrl);
      assert.equal(uninitializedPublicSettings.status, 200);
      assert.deepEqual(await uninitializedPublicSettings.json(), { data: null });
      assert.match(uninitializedPublicSettings.headers.get("cache-control") ?? "", /s-maxage=60/);
      assert.deepEqual(await (await fetch(businessSettingsUrl, { headers: sessionHeaders })).json(), { data: null });
      assert.equal((await fetch(businessSettingsUrl, { headers: bffHeaders })).status, 401,
        "the owner settings route rejects requests without an owner session");
      const noCsrfSettings = await fetch(businessSettingsUrl, {
        method: "PUT", headers: { ...sessionHeaders, "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: null, businessName: "Auray Atelier", supportEmail: null, supportPhone: null, whatsappUrl: null, businessAddress: null, lowStockThreshold: 5 }),
      });
      assert.equal(noCsrfSettings.status, 403, "owner settings mutations require CSRF");
      const wrongOriginSettings = await fetch(businessSettingsUrl, {
        method: "PUT", headers: { ...sessionHeaders, origin: "https://attacker.example.invalid", "x-csrf-token": httpSession.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: null, businessName: "Auray Atelier", supportEmail: null, supportPhone: null, whatsappUrl: null, businessAddress: null, lowStockThreshold: 5 }),
      });
      assert.equal(wrongOriginSettings.status, 403, "owner settings mutations reject an untrusted Origin");
      const settingsInput = {
        expectedVersion: null,
        businessName: "  Auray Atelier  ",
        supportEmail: "  Support@example.test  ",
        supportPhone: " +2348012345678 ",
        whatsappUrl: " https://wa.me/2348012345678 ",
        businessAddress: " Lagos, Nigeria ",
        lowStockThreshold: 7,
      };
      const invalidSettings = await fetch(businessSettingsUrl, {
        method: "PUT", headers: { ...sessionHeaders, "x-csrf-token": httpSession.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({ ...settingsInput, credentials: "should-not-be-accepted" }),
      });
      assert.equal(invalidSettings.status, 422, "unknown settings properties are rejected through the API validation error contract");
      const createdSettingsResponse = await fetch(businessSettingsUrl, {
        method: "PUT", headers: { ...sessionHeaders, "x-csrf-token": httpSession.csrfToken, "content-type": "application/json" },
        body: JSON.stringify(settingsInput),
      });
      assert.equal(createdSettingsResponse.status, 200, `owner can initialize settings: ${await createdSettingsResponse.clone().text()}`);
      const createdSettings = await createdSettingsResponse.json() as { data: Record<string, unknown> };
      assert.equal(createdSettings.data.version, 1);
      assert.equal(createdSettings.data.businessName, "Auray Atelier");
      assert.equal(createdSettings.data.supportEmail, "Support@example.test",
        "contact normalization trims values and preserves the email local-part case");
      assert.equal(createdSettings.data.supportPhone, "+2348012345678");
      const ownerSettingsResponse = await fetch(businessSettingsUrl, { headers: sessionHeaders });
      assert.equal(ownerSettingsResponse.status, 200);
      const ownerSettingsPayload = await ownerSettingsResponse.json() as { data: Record<string, unknown> };
      assert.deepEqual(Object.keys(ownerSettingsPayload.data).sort(),
        ["businessAddress", "businessName", "createdAt", "lowStockThreshold", "supportEmail", "supportPhone", "updatedAt", "version", "whatsappUrl"]);
      assert.equal(ownerSettingsPayload.data.lowStockThreshold, 7);
      const concurrentSettings = await Promise.all([1, 2].map((suffix) => fetch(businessSettingsUrl, {
        method: "PUT", headers: { ...sessionHeaders, "x-csrf-token": httpSession.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({ ...settingsInput, expectedVersion: 1, businessName: `Auray Atelier ${suffix}` }),
      })));
      assert.deepEqual(concurrentSettings.map((result) => result.status).sort(), [200, 409],
        "concurrent writes with the same version allow exactly one winner");
      const staleSettings = await fetch(businessSettingsUrl, {
        method: "PUT", headers: { ...sessionHeaders, "x-csrf-token": httpSession.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({ ...settingsInput, expectedVersion: 1 }),
      });
      assert.equal(staleSettings.status, 409);
      const staleSettingsBody = await staleSettings.json() as { code: string; currentVersion?: number };
      assert.equal(staleSettingsBody.code, "BUSINESS_SETTINGS_VERSION_CONFLICT");
      assert.equal(staleSettingsBody.currentVersion, 2);
      const publicSettings = await fetch(publicSettingsUrl);
      const publicSettingsPayload = await publicSettings.json() as { data: Record<string, unknown> };
      assert.deepEqual(Object.keys(publicSettingsPayload.data).sort(), ["businessAddress", "businessName", "supportEmail", "supportPhone", "whatsappUrl"]);
      const clearedSettingsResponse = await fetch(businessSettingsUrl, {
        method: "PUT", headers: { ...sessionHeaders, "x-csrf-token": httpSession.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({
          expectedVersion: 2,
          businessName: publicSettingsPayload.data.businessName,
          supportEmail: "   ",
          supportPhone: " ",
          whatsappUrl: "   ",
          businessAddress: " ",
          lowStockThreshold: 5,
        }),
      });
      assert.equal(clearedSettingsResponse.status, 200, "owner can clear optional contacts: " + await clearedSettingsResponse.clone().text());
      const clearedOwnerSettings = await clearedSettingsResponse.json() as { data: Record<string, unknown> };
      const clearedPublicSettings = await (await fetch(publicSettingsUrl)).json() as { data: Record<string, unknown> };
      for (const field of ["supportEmail", "supportPhone", "whatsappUrl", "businessAddress"]) {
        assert.equal(clearedOwnerSettings.data[field], null, "owner read returns null for cleared " + field);
        assert.equal(clearedPublicSettings.data[field], null, "public read returns null for cleared " + field);
      }
      const settingsAudit = await pool.query<{ action: string; details: Record<string, unknown> }>(
        "select action,details from audit_events where action in ('business_settings.created','business_settings.updated') order by (details->>'version')::int",
      );
      assert.deepEqual(settingsAudit.rows, [
        { action: "business_settings.created", details: { version: 1, changedFields: ["businessName", "supportEmail", "supportPhone", "whatsappUrl", "businessAddress", "lowStockThreshold"] } },
        { action: "business_settings.updated", details: { version: 2, changedFields: ["businessName"] } },
        { action: "business_settings.updated", details: { version: 3, changedFields: ["supportEmail", "supportPhone", "whatsappUrl", "businessAddress", "lowStockThreshold"] } },
      ], "audit rows contain exactly the version and changed field names, with no contact values");
      const noCsrfRefund = await fetch(`${httpBase}/admin/refunds`, {
        method: "POST", headers: { ...sessionHeaders, "content-type": "application/json" },
        body: JSON.stringify({ paymentAttemptId: randomUUID(), amountKobo: "10000", idempotencyKey: `refund-http-${randomUUID()}`, confirmed: true }),
      });
      assert.equal(noCsrfRefund.status, 403, "refund initiation requires CSRF even for an MFA-complete owner session");
      const unconfirmedRefund = await fetch(`${httpBase}/admin/refunds`, {
        method: "POST", headers: { ...sessionHeaders, "x-csrf-token": httpSession.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({ paymentAttemptId: randomUUID(), amountKobo: "10000", idempotencyKey: `refund-http-${randomUUID()}`, confirmed: false }),
      });
      assert.equal(unconfirmedRefund.status, 400, "valid owner authentication cannot bypass explicit refund confirmation");
      assert.equal((await fetch(`${httpBase}/admin/catalog/categories`, { headers: sessionHeaders })).status, 200,
        "an owner session can read the protected catalogue route");
      assert.equal((await fetch(`${httpBase}/admin/catalog/categories`, { headers: { ...sessionHeaders, authorization: `Bearer ${httpChallenge.challengeToken}` } })).status, 401,
        "a password challenge is not an owner session");
      const newCategory = { name: "HTTP contract category", slug: "http-contract-category" };
      const categoryUrl = `${httpBase}/admin/catalog/categories`;
      const mutation = (headers: Record<string, string>) => fetch(categoryUrl, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(newCategory),
      });
      assert.equal((await mutation(sessionHeaders)).status, 403, "owner mutation requires CSRF");
      assert.equal((await mutation({ ...sessionHeaders, "x-csrf-token": "A".repeat(43) })).status, 403,
        "owner mutation rejects a mismatched CSRF token");
      assert.equal((await mutation({ ...sessionHeaders, origin: "https://attacker.example.invalid", "x-csrf-token": httpSession.csrfToken })).status, 403,
        "owner mutation rejects a mismatched Origin");
      assert.equal((await mutation({ ...sessionHeaders, "x-csrf-token": httpSession.csrfToken })).status, 201,
        "valid BFF, owner session, Origin and CSRF authorize a catalogue write");
      assert.equal((await fetch(`${httpBase}/admin/auth/session`, { headers: { authorization: `Bearer ${httpSession.sessionToken}`, ...bffHeaders } })).status, 200);
      assert.equal((await fetch(`${httpBase}/admin/auth/session`, { headers: { authorization: `Bearer ${httpSession.sessionToken}` } })).status, 401,
        "session credentials without the BFF transport key are rejected");
      assert.equal((await fetch(`${httpBase}/admin/auth/session`, { headers: bffHeaders })).status, 401,
        "the BFF key without an owner session is rejected");
      const logoutResponse = await fetch(`${httpBase}/admin/auth/logout`, {
        method: "POST",
        headers: { ...sessionHeaders, "x-csrf-token": httpSession.csrfToken },
      });
      assert.equal(logoutResponse.status, 201);
      assert.equal((await fetch(`${httpBase}/admin/auth/session`, { headers: sessionHeaders })).status, 401,
        "HTTP logout revokes the session");

      const recoveryLoginResponse = await fetch(`${httpBase}/admin/auth/login`, {
        method: "POST",
        headers: { ...bffHeaders, "content-type": "application/json" },
        body: JSON.stringify({ email: "schema-test@example.invalid", password: ownerPassword }),
      });
      const recoveryChallenge = await recoveryLoginResponse.json() as { challengeToken: string; challengeCsrfToken: string };
      const startRecovery = await fetch(`${httpBase}/admin/auth/mfa/recovery`, {
        method: "POST",
        headers: { ...bffHeaders, "content-type": "application/json", "x-csrf-token": recoveryChallenge.challengeCsrfToken },
        body: JSON.stringify({ challengeToken: recoveryChallenge.challengeToken, recoveryCode: reenrolled.recoveryCodes[0] }),
      });
      assert.equal(startRecovery.status, 201);
      const httpGrant = await startRecovery.json() as { recoveryGrantToken: string; recoveryGrantCsrfToken: string };
      const httpGrantHash = createHash("sha256").update(httpGrant.recoveryGrantToken).digest("hex");
      const httpGrantHeaders = { ...bffHeaders, authorization: `Recovery ${httpGrant.recoveryGrantToken}` };
      const legacyGet = await fetch(`${httpBase}/admin/auth/mfa/recovery-enrollment`, { headers: { ...httpGrantHeaders, "x-csrf-token": httpGrant.recoveryGrantCsrfToken } });
      assert.equal(legacyGet.status, 404, "recovery seed retrieval is not available through GET");
      const noCsrfSeed = await fetch(`${httpBase}/admin/auth/mfa/recovery-enrollment`, { method: "POST", headers: httpGrantHeaders });
      assert.equal(noCsrfSeed.status, 403, "seed retrieval requires grant-bound CSRF");
      const wrongCsrfSeed = await fetch(`${httpBase}/admin/auth/mfa/recovery-enrollment`, {
        method: "POST", headers: { ...httpGrantHeaders, "x-csrf-token": "A".repeat(43) },
      });
      assert.equal(wrongCsrfSeed.status, 401, "seed retrieval rejects a foreign grant CSRF token");
      const missingOriginSeed = await fetch(`${httpBase}/admin/auth/mfa/recovery-enrollment`, {
        method: "POST",
        headers: Object.fromEntries(Object.entries({ ...httpGrantHeaders, "x-csrf-token": httpGrant.recoveryGrantCsrfToken }).filter(([key]) => key.toLowerCase() !== "origin")),
      });
      assert.equal(missingOriginSeed.status, 403, "seed retrieval requires the browser Origin");
      const wrongOriginSeed = await fetch(`${httpBase}/admin/auth/mfa/recovery-enrollment`, {
        method: "POST", headers: { ...httpGrantHeaders, origin: "https://attacker.example.invalid", "x-csrf-token": httpGrant.recoveryGrantCsrfToken },
      });
      assert.equal(wrongOriginSeed.status, 403, "seed retrieval rejects a foreign browser Origin");
      const grantExpiryBeforeRetrieval = (await pool.query("select expires_at from admin_mfa_recovery_grants where token_hash=$1", [httpGrantHash])).rows[0]!.expires_at as Date;
      const seedRequest = () => fetch(`${httpBase}/admin/auth/mfa/recovery-enrollment`, {
        method: "POST", headers: { ...httpGrantHeaders, "x-csrf-token": httpGrant.recoveryGrantCsrfToken },
      });
      const seedResponse = await seedRequest();
      assert.equal(seedResponse.status, 201);
      const seedPayload = await seedResponse.json() as { totpSecret: string; requiresPasswordSetup: boolean };
      confirmedHttpTotpSecret = seedPayload.totpSecret;
      activeTotpSecret = seedPayload.totpSecret;
      assert.equal(seedPayload.requiresPasswordSetup, false, "ordinary recovery grants do not request a password change");
      const repeatedSeedResponse = await seedRequest();
      const repeatedSeedPayload = await repeatedSeedResponse.json() as { totpSecret: string };
      assert.equal(repeatedSeedPayload.totpSecret, seedPayload.totpSecret,
        "repeated valid seed retrieval returns the same pending secret without consuming the grant");
      assert.equal(Number((await pool.query("select attempts from admin_mfa_recovery_grants where token_hash=$1", [httpGrantHash])).rows[0]!.attempts), 0);
      const grantExpiryAfterRetrieval = (await pool.query("select expires_at from admin_mfa_recovery_grants where token_hash=$1", [httpGrantHash])).rows[0]!.expires_at as Date;
      assert.equal(grantExpiryAfterRetrieval.getTime(), grantExpiryBeforeRetrieval.getTime(),
        "repeated seed retrieval neither consumes nor extends the recovery grant");
      const recoveryConfirmStep = Math.floor(Date.now() / 30_000);
      const confirmRecovery = await fetch(`${httpBase}/admin/auth/mfa/recovery-enrollment/confirm`, {
        method: "POST",
        headers: { ...httpGrantHeaders, "content-type": "application/json", "x-csrf-token": httpGrant.recoveryGrantCsrfToken },
        body: JSON.stringify({ code: totpCode(seedPayload.totpSecret, recoveryConfirmStep * 30_000 + 1_000) }),
      });
      assert.equal(confirmRecovery.status, 201);
      const confirmedRecovery = await confirmRecovery.json() as { sessionToken: string; csrfToken: string };
      const recoveryRotationStep = Math.max(recoveryConfirmStep + 1, Math.floor(Date.now() / 30_000));
      const rotateHttpCodes = await fetch(`${httpBase}/admin/auth/mfa/recovery-codes/rotate`, {
        method: "POST",
        headers: { ...bffHeaders, authorization: `Bearer ${confirmedRecovery.sessionToken}`, "x-csrf-token": confirmedRecovery.csrfToken, "content-type": "application/json" },
        body: JSON.stringify({ code: totpCode(seedPayload.totpSecret, recoveryRotationStep * 30_000 + 1_000) }),
      });
      assert.equal(rotateHttpCodes.status, 201, "HTTP recovery-code rotation requires and accepts a session, Origin, CSRF, and fresh TOTP");
      assert.equal((await rotateHttpCodes.json() as { recoveryCodes: string[] }).recoveryCodes.length, 10);
    } finally {
      await httpApp.close();
      for (const key of processEnvKeys) {
        const value = previousProcessEnv.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    await assert.rejects(auth.authenticate(readSession, false), /Unauthorized/);
    assert.equal(reenrolled.recoveryCodes.length, 10);
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_recovery_codes where used_at is null")).rows[0]!.count), 10);

    const cliRotatedKey = randomBytes(32).toString("base64url");
    await pool.query("delete from admin_auth_rate_limits");
    await pool.query("delete from admin_auth_challenges");
    const pendingKeyRotationChallenge = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_auth_challenges")).rows[0]!.count), 1);
    const cliRotation = runApiScript("maintenance/rotate-admin-auth-encryption.ts", {
      DATABASE_URL: connectionString,
      ADMIN_AUTH_ENCRYPTION_KEYS: JSON.stringify({ next: cliRotatedKey, rotated: rotatedEncryptionKey }),
      ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: "next",
    });
    assert.equal(cliRotation.status, 0, `key rotation CLI exited ${cliRotation.status}`);
    assert.doesNotMatch(`${cliRotation.stdout}${cliRotation.stderr}`, new RegExp(`${cliRotatedKey}|${rotatedEncryptionKey}|${recoveryEnrollment.totpSecret}|${activeTotpSecret}`),
      "the rotation CLI does not print encryption keys or the TOTP seed");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_auth_challenges")).rows[0]!.count), 0,
      "successful key rotation revokes short-lived challenges");
    await assert.rejects(auth.completeChallenge(
      pendingKeyRotationChallenge.challengeToken,
      wrongTotpCode(recoveryEnrollment.totpSecret),
      postRequest(pendingKeyRotationChallenge.challengeCsrfToken),
    ), /Unauthorized/, "a challenge captured before key rotation cannot be completed afterward");
    assert.match((await pool.query("select totp_secret_encrypted from admin_users where id=1")).rows[0]!.totp_secret_encrypted, /^next\./,
      "the active TOTP seed is re-encrypted under the CLI-selected key");
    env.ADMIN_AUTH_ENCRYPTION_KEYS = JSON.stringify({ next: cliRotatedKey });
    env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID = "next";
    const postRotationCurrentStep = Math.floor(Date.now() / 30_000);
    await pool.query("update admin_users set totp_last_step=$1 where id=1", [postRotationCurrentStep - 2]);
    await pool.query("delete from admin_auth_rate_limits");
    const postRotationLogin = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    const postRotationSession = await auth.completeChallenge(
      postRotationLogin.challengeToken,
      totpCode(confirmedHttpTotpSecret!, postRotationCurrentStep * 30_000 + 1_000),
      postRequest(postRotationLogin.challengeCsrfToken),
    ) as { sessionToken: string };
    assert.ok(postRotationSession.sessionToken,
      "TOTP login still works after successful CLI key rotation and old-key retirement");

    // Exercise two concurrent MFA completions for the same TOTP step. Only one may create a session.
    const currentStep = Math.floor(Date.now() / 30_000);
    await pool.query("update admin_users set totp_last_step=$1 where id=1", [currentStep - 1]);
    await pool.query("delete from admin_auth_rate_limits");
    const concurrentA = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    const concurrentB = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    const sameStepCode = totpCode(activeTotpSecret, currentStep * 30_000 + 1_000);
    const competingMfa = await Promise.allSettled([
      auth.completeChallenge(concurrentA.challengeToken, sameStepCode, postRequest(concurrentA.challengeCsrfToken)),
      auth.completeChallenge(concurrentB.challengeToken, sameStepCode, postRequest(concurrentB.challengeCsrfToken)),
    ]);
    assert.equal(competingMfa.filter((entry) => entry.status === "fulfilled").length, 1, "concurrent TOTP replay can create only one session");
    assert.equal(competingMfa.filter((entry) => entry.status === "rejected").length, 1);
    const liveSession = competingMfa.find((entry) => entry.status === "fulfilled")!.status === "fulfilled"
      ? (competingMfa.find((entry) => entry.status === "fulfilled") as PromiseFulfilledResult<{ sessionToken: string; csrfToken: string }>).value
      : undefined;
    assert.ok(liveSession);
    const rotationCode = totpCode(activeTotpSecret, (Math.floor(Date.now() / 30_000) + 1) * 30_000 + 1_000);
    const rotated = await auth.rotateRecoveryCodes({
      method: "POST",
      headers: { authorization: `Bearer ${liveSession.sessionToken}`, origin: "https://admin.example.invalid", "x-csrf-token": liveSession.csrfToken },
    }, rotationCode);
    assert.equal(rotated.recoveryCodes.length, 10, "authenticated fresh TOTP permits recovery-code rotation");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_recovery_codes where used_at is null")).rows[0]!.count), 10);

    const expiredToken = randomBytes(32).toString("base64url");
    await pool.query("insert into admin_sessions (admin_user_id,token_hash,csrf_token_hash,credential_version,created_at,expires_at) values (1,$1,$2,(select credential_version from admin_users where id=1),now()-interval '2 seconds',now()-interval '1 second')", [createHash("sha256").update(expiredToken).digest("hex"), createHash("sha256").update("irrelevant-csrf").digest("hex")]);
    await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${expiredToken}` } }, false), /Unauthorized/);
    const boundaryToken = randomBytes(32).toString("base64url");
    await pool.query("insert into admin_sessions (admin_user_id,token_hash,csrf_token_hash,credential_version,created_at,expires_at) values (1,$1,$2,(select credential_version from admin_users where id=1),now()-interval '2 seconds',clock_timestamp())", [createHash("sha256").update(boundaryToken).digest("hex"), createHash("sha256").update("boundary-csrf").digest("hex")]);
    await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${boundaryToken}` } }, false), /Unauthorized/, "session expiry is exclusive at the exact database boundary");
    const logoutRequest = { method: "POST", headers: { authorization: `Bearer ${liveSession.sessionToken}`, origin: "https://admin.example.invalid", "x-csrf-token": liveSession.csrfToken } };
    await pool.query(`create or replace function reject_admin_logout_audit() returns trigger language plpgsql as $$ begin if new.action='admin.logout' then raise exception 'simulated logout audit failure'; end if; return new; end; $$`);
    await pool.query("create trigger reject_admin_logout_audit before insert on audit_events for each row execute function reject_admin_logout_audit()");
    try {
      await assert.rejects(auth.logout(logoutRequest), /simulated logout audit failure/);
    } finally {
      await pool.query("drop trigger reject_admin_logout_audit on audit_events");
      await pool.query("drop function reject_admin_logout_audit()");
    }
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where token_hash=$1 and revoked_at is null", [createHash("sha256").update(liveSession.sessionToken).digest("hex")])).rows[0]!.count), 1,
      "logout audit failure rolls the revocation back");
    await auth.logout(logoutRequest);
    await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${liveSession.sessionToken}` } }, false));
    assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='admin.login_failed' and actor_admin_id is null")).rows[0]!.count), 11,
      "failed-login audit does not assume an existing owner actor");
    const rateBuckets = (await pool.query<{ bucket_hash: string }>("select bucket_hash from admin_auth_rate_limits")).rows.map((row) => row.bucket_hash);
    assert.ok(rateBuckets.every((bucketHash) => bucketHash !== "schema-test@example.invalid" && bucketHash !== clientId && bucketHash !== "127.0.0.1"),
      "persisted auth rate-limit identities do not contain the raw email, client ID, or peer address");

    await authContext.test("account security reset, password change and email verification are transactional and single use", async () => {
      await pool.query("delete from admin_auth_rate_limits");

      const checkRecoveryRateOrder = async (
        clientKey: string,
        sharedKey: string,
        attempt: (request: ReturnType<typeof postRequest>) => Promise<unknown>,
      ) => {
        await pool.query("delete from admin_auth_rate_limits");
        const limitedClient = randomBytes(32).toString("base64url");
        const anotherClient = randomBytes(32).toString("base64url");
        const sharedHash = createHash("sha256").update(sharedKey).digest("hex");
        const currentWindow = async () => (await pool.query<{ started: Date }>(
          "select to_timestamp(floor(extract(epoch from clock_timestamp()) / 900) * 900) as started")).rows[0]!.started;
        let stableWindow = false;
        for (let retry = 0; retry < 3 && !stableWindow; retry += 1) {
          await pool.query("delete from admin_auth_rate_limits");
          const started = await currentWindow();
          const rejected: boolean[] = [];
          let crossedWindow = false;
          const run = async (client: string) => {
            if ((await currentWindow()).getTime() !== started.getTime()) { crossedWindow = true; return; }
            try { await attempt(postRequest(undefined, "https://admin.example.invalid", client)); rejected.push(false); }
            catch (error) {
              rejected.push(typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 429);
            }
            if ((await currentWindow()).getTime() !== started.getTime()) crossedWindow = true;
          };
          for (let index = 0; index < 5 && !crossedWindow; index += 1) await run(limitedClient);
          if (!crossedWindow) await run(limitedClient);
          const localCapacity = Number((await pool.query(
            "select attempt_count from admin_auth_rate_limits where bucket_hash=$1 and window_started_at=$2", [sharedHash, started])).rows[0]?.attempt_count ?? 0);
          if (!crossedWindow) await run(anotherClient);
          crossedWindow ||= (await currentWindow()).getTime() !== started.getTime();
          if (crossedWindow) continue;
          stableWindow = true;
          assert.deepEqual(rejected, [false, false, false, false, false, true, false],
            `${clientKey} applies local and shared limits within one 15-minute window`);
          assert.equal(localCapacity, 5, `${clientKey} local rejection does not consume shared capacity`);
          assert.equal(Number((await pool.query(
            "select attempt_count from admin_auth_rate_limits where bucket_hash=$1 and window_started_at=$2", [sharedHash, started])).rows[0]!.attempt_count), 6,
          `${clientKey} still charges shared capacity to admitted requests from independent clients`);
        }
        assert.ok(stableWindow, `${clientKey} rate-limit fixture did not cross a 15-minute database window`);
      };
      await checkRecoveryRateOrder("password reset request", "password-reset-request-capacity|1", (request) => auth.requestPasswordReset("unknown@example.invalid", request));
      await checkRecoveryRateOrder("password reset proof", "password-reset-proof-capacity|1", (request) =>
        auth.completePasswordReset("T".repeat(43), "totp", "123456", "recovered password phrase", request));
      await checkRecoveryRateOrder("email verification", "email-verification-capacity|1", (request) => auth.verifyEmailChange("T".repeat(43), request));
      await pool.query("delete from admin_auth_rate_limits");

      await pool.query(`create or replace function reject_password_reset_outbox_insert() returns trigger language plpgsql as $$
        begin if new.event_type='admin.account_security.password_reset_requested' then raise exception 'simulated owner-specific outbox failure'; end if; return new; end; $$`);
      await pool.query("create trigger reject_password_reset_outbox_insert before insert on email_outbox for each row execute function reject_password_reset_outbox_insert()");
      let failedEnqueueAcknowledgement: { accepted: true };
      try {
        failedEnqueueAcknowledgement = await auth.requestPasswordReset("schema-test@example.invalid", postRequest());
      } finally {
        await pool.query("drop trigger reject_password_reset_outbox_insert on email_outbox");
        await pool.query("drop function reject_password_reset_outbox_insert()");
      }
      assert.deepEqual(failedEnqueueAcknowledgement!, await auth.requestPasswordReset("unknown@example.invalid", postRequest()),
        "account-specific reset enqueue failures return the same acknowledgement as an unknown address");
      assert.equal(Number((await pool.query("select count(*)::int as count from admin_account_security_challenges where purpose='password_reset'")).rows[0]!.count), 0,
        "account-specific outbox failure rolls back challenge creation");

      const unknownResponse = await auth.requestPasswordReset("unknown@example.invalid", postRequest());
      assert.deepEqual(unknownResponse, { accepted: true });
      assert.equal(Number((await pool.query("select count(*)::int as count from admin_account_security_challenges")).rows[0]!.count), 0,
        "unknown addresses receive a generic acknowledgement without creating a challenge");
      assert.deepEqual(await auth.requestPasswordReset("schema-test@example.invalid", postRequest()), { accepted: true });
      const firstChallenge = (await pool.query<{ id: string }>("select id from admin_account_security_challenges where purpose='password_reset' and revoked_at is null order by created_at desc limit 1")).rows[0]!;
      const firstEmail = await auth.resolveAccountSecurityEmail(firstChallenge.id);
      assert.ok(firstEmail);
      assert.match(firstEmail.html, /#token=[A-Za-z0-9_-]{43}/, "bearer token is carried in the URL fragment");
      const firstToken = /#token=([A-Za-z0-9_-]{43})/.exec(firstEmail.html)![1]!;
      assert.equal((await pool.query<{ valid: boolean }>("select expires_at > clock_timestamp() as valid from admin_account_security_challenges where id=$1", [firstChallenge.id])).rows[0]!.valid, true,
        "the reset challenge is valid immediately before the consumption attempt");
      assert.equal((await pool.query("select payload from email_outbox where event_type='admin.account_security.password_reset_requested' order by created_at desc limit 1")).rows[0]!.payload.challengeId, firstChallenge.id,
        "transactional outbox stores only a challenge identifier, never its bearer token");
      const passwordHashBeforeExpiryRace = (await pool.query("select password_hash from admin_users where id=1")).rows[0]!.password_hash;
      await pool.query(`create or replace function expire_reset_challenge_on_attempt() returns trigger language plpgsql as $$
        begin if new.id='${firstChallenge.id}' and new.attempts=old.attempts+1 then new.expires_at := old.created_at + interval '1 millisecond'; end if; return new; end; $$`);
      await pool.query("create trigger expire_reset_challenge_on_attempt before update of attempts on admin_account_security_challenges for each row execute function expire_reset_challenge_on_attempt()");
      try {
        await assert.rejects(auth.completePasswordReset(firstToken, "recovery_code", rotated.recoveryCodes[1]!, "recovered password phrase", postRequest()), /Unauthorized/,
          "a reset challenge that expires after selection cannot be consumed");
      } finally {
        await pool.query("drop trigger expire_reset_challenge_on_attempt on admin_account_security_challenges");
        await pool.query("drop function expire_reset_challenge_on_attempt()");
      }
      assert.equal(Number((await pool.query("select count(*)::int as count from admin_recovery_codes where code_hash=$1 and used_at is null", [createHash("sha256").update(rotated.recoveryCodes[1]!).digest("hex")])).rows[0]!.count), 1,
        "expiry at consumption rolls back recovery-code use");
      assert.equal((await pool.query("select password_hash from admin_users where id=1")).rows[0]!.password_hash, passwordHashBeforeExpiryRace,
        "expiry at consumption rolls back the credential change");
      assert.equal((await pool.query("select consumed_at from admin_account_security_challenges where id=$1", [firstChallenge.id])).rows[0]!.consumed_at, null,
        "expiry at consumption rolls back the challenge attempt and consumption");
      await pool.query("update admin_account_security_challenges set expires_at=clock_timestamp()+interval '1 hour' where id=$1", [firstChallenge.id]);

      await auth.requestPasswordReset("schema-test@example.invalid", postRequest());
      await assert.rejects(auth.completePasswordReset(firstToken, "recovery_code", rotated.recoveryCodes[2]!, "recovered password phrase", postRequest()), /Unauthorized/,
        "a superseded reset token remains invalid even if its expiry is extended in the test fixture");
      assert.equal(Number((await pool.query("select count(*)::int as count from admin_recovery_codes where code_hash=$1 and used_at is null", [createHash("sha256").update(rotated.recoveryCodes[2]!).digest("hex")])).rows[0]!.count), 1,
        "a superseded challenge does not consume a valid recovery code");
      const activeChallenge = (await pool.query<{ id: string }>("select id from admin_account_security_challenges where purpose='password_reset' and revoked_at is null order by created_at desc limit 1")).rows[0]!;
      const activeEmail = await auth.resolveAccountSecurityEmail(activeChallenge.id);
      const tokenForReset = /#token=([A-Za-z0-9_-]{43})/.exec(activeEmail!.html)![1]!;
      await assert.rejects(auth.completePasswordReset(tokenForReset, "recovery_code", "A".repeat(22), "recovered password phrase", postRequest()), /Unauthorized/,
        "invalid MFA proof is rejected");
      assert.equal(Number((await pool.query("select attempts from admin_account_security_challenges where id=$1", [activeChallenge.id])).rows[0]!.attempts), 1,
        "failed proof consumes a bounded challenge attempt");
      const recoveryProof = rotated.recoveryCodes[0]!;
      const resetSessionStep = Math.floor(Date.now() / 30_000);
      await pool.query("update admin_users set totp_last_step=$1 where id=1", [resetSessionStep - 1]);
      const resetLogin = await auth.login("schema-test@example.invalid", ownerPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
      const resetSession = await auth.completeChallenge(resetLogin.challengeToken, totpCode(activeTotpSecret, resetSessionStep * 30_000 + 1_000), postRequest(resetLogin.challengeCsrfToken)) as { sessionToken: string };
      await assert.doesNotReject(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${resetSession.sessionToken}` } }, false),
        "the session selected for invalidation is valid before reset");
      const resetRace = await Promise.allSettled([
        auth.completePasswordReset(tokenForReset, "recovery_code", recoveryProof, "recovered password phrase", postRequest()),
        auth.completePasswordReset(tokenForReset, "recovery_code", recoveryProof, "recovered password phrase", postRequest()),
      ]);
      assert.equal(resetRace.filter((entry) => entry.status === "fulfilled").length, 1, "concurrent reset attempts consume the challenge and recovery proof once");
      assert.equal(resetRace.filter((entry) => entry.status === "rejected").length, 1);
      await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${resetSession.sessionToken}` } }, false), /Unauthorized/,
        "password recovery revokes prior sessions");
      assert.equal((await pool.query("select token_key_id from admin_account_security_challenges where id=$1", [activeChallenge.id])).rows[0]!.token_key_id, "next");

      await pool.query("delete from admin_auth_rate_limits");
      const loginStep = Math.floor(Date.now() / 30_000);
      // Previous replay tests deliberately advanced the stored step to exercise future-window boundaries.
      // Reset only this isolated fixture so the account-security flow does not need to wait for that test window.
      await pool.query("update admin_users set totp_last_step=$1 where id=1", [loginStep - 1]);
      const ownerLogin = await auth.login("schema-test@example.invalid", "recovered password phrase", postRequest()) as { challengeToken: string; challengeCsrfToken: string };
      const ownerSession = await auth.completeChallenge(ownerLogin.challengeToken, totpCode(activeTotpSecret, loginStep * 30_000 + 1_000), postRequest(ownerLogin.challengeCsrfToken)) as { sessionToken: string; csrfToken: string };
      const passwordStep = loginStep + 1;
      const passwordChangeRequest = {
        method: "POST", headers: { ...postRequest().headers, authorization: `Bearer ${ownerSession.sessionToken}`, "x-csrf-token": ownerSession.csrfToken },
      };
      await assert.rejects(auth.changePassword("incorrect current password", totpCode(activeTotpSecret, passwordStep * 30_000 + 1_000), "changed password phrase", passwordChangeRequest), /Forbidden/,
        "password change returns a correctable proof error without invalidating the owner session");
      await assert.doesNotReject(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${ownerSession.sessionToken}` } }, false));
      await assert.rejects(auth.changePassword("recovered password phrase", wrongTotpCode(activeTotpSecret), "changed password phrase", passwordChangeRequest), /Forbidden/,
        "password change returns a correctable MFA error without invalidating the owner session");
      await assert.doesNotReject(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${ownerSession.sessionToken}` } }, false));
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='admin.password_change_failed'")).rows[0]!.count), 2,
        "both rejected password-change proofs commit their audit events");
      const passwordRace = await Promise.allSettled([
        auth.changePassword("recovered password phrase", totpCode(activeTotpSecret, passwordStep * 30_000 + 1_000), "changed password phrase", passwordChangeRequest),
        auth.changePassword("recovered password phrase", totpCode(activeTotpSecret, passwordStep * 30_000 + 1_000), "changed password phrase", passwordChangeRequest),
      ]);
      assert.equal(passwordRace.filter((entry) => entry.status === "fulfilled").length, 1, "concurrent password changes consume the fresh TOTP step and session once");
      assert.equal(passwordRace.filter((entry) => entry.status === "rejected").length, 1);
      const changedPasswordSession = (passwordRace.find((entry) => entry.status === "fulfilled") as PromiseFulfilledResult<{ sessionToken: string; csrfToken: string }>).value;
      await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${ownerSession.sessionToken}` } }, false), /Unauthorized/,
        "password change rotates the current session token");
      assert.doesNotThrow(() => assert.match(changedPasswordSession.sessionToken, /^[A-Za-z0-9_-]{43}$/));

      while (Math.floor(Date.now() / 30_000) <= loginStep) await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      const emailStep = Math.floor(Date.now() / 30_000) + 1;
      await assert.rejects(auth.requestEmailChange("new-owner@example.invalid", "incorrect current password", totpCode(activeTotpSecret, emailStep * 30_000 + 1_000), {
        method: "POST", headers: { ...postRequest().headers, authorization: `Bearer ${changedPasswordSession.sessionToken}`, "x-csrf-token": changedPasswordSession.csrfToken },
      }), /Forbidden/, "email change returns a correctable password error");
      await assert.doesNotReject(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${changedPasswordSession.sessionToken}` } }, false));
      await assert.rejects(auth.requestEmailChange("new-owner@example.invalid", "changed password phrase", wrongTotpCode(activeTotpSecret), {
        method: "POST", headers: { ...postRequest().headers, authorization: `Bearer ${changedPasswordSession.sessionToken}`, "x-csrf-token": changedPasswordSession.csrfToken },
      }), /Forbidden/, "email change returns a correctable MFA error");
      await assert.doesNotReject(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${changedPasswordSession.sessionToken}` } }, false));
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='admin.login_email_change_failed'")).rows[0]!.count), 2,
        "both rejected email-change proofs commit their audit events");
      await auth.requestEmailChange("new-owner@example.invalid", "changed password phrase", totpCode(activeTotpSecret, emailStep * 30_000 + 1_000), {
        method: "POST", headers: { ...postRequest().headers, authorization: `Bearer ${changedPasswordSession.sessionToken}`, "x-csrf-token": changedPasswordSession.csrfToken },
      });
      assert.equal((await pool.query("select email from admin_users where id=1")).rows[0]!.email, "schema-test@example.invalid",
        "login identity remains unchanged until verification");
      const emailChallenge = (await pool.query<{ id: string }>("select id from admin_account_security_challenges where purpose='email_verification' and revoked_at is null order by created_at desc limit 1")).rows[0]!;
      const verificationEmail = await auth.resolveAccountSecurityEmail(emailChallenge.id);
      const verifyToken = /#token=([A-Za-z0-9_-]{43})/.exec(verificationEmail!.html)![1]!;
      assert.equal((await pool.query<{ valid: boolean }>("select expires_at > clock_timestamp() as valid from admin_account_security_challenges where id=$1", [emailChallenge.id])).rows[0]!.valid, true,
        "the email-verification challenge is valid immediately before the consumption attempt");
      await pool.query(`create or replace function expire_email_challenge_on_attempt() returns trigger language plpgsql as $$
        begin if new.id='${emailChallenge.id}' and new.attempts=old.attempts+1 then new.expires_at := old.created_at + interval '1 millisecond'; end if; return new; end; $$`);
      await pool.query("create trigger expire_email_challenge_on_attempt before update of attempts on admin_account_security_challenges for each row execute function expire_email_challenge_on_attempt()");
      try {
        await assert.rejects(auth.verifyEmailChange(verifyToken, postRequest()), /Unauthorized/,
          "an email-verification challenge that expires after selection cannot be consumed");
      } finally {
        await pool.query("drop trigger expire_email_challenge_on_attempt on admin_account_security_challenges");
        await pool.query("drop function expire_email_challenge_on_attempt()");
      }
      assert.equal((await pool.query("select consumed_at,attempts from admin_account_security_challenges where id=$1", [emailChallenge.id])).rows[0]!.consumed_at, null,
        "expiry at email-verification consumption rolls back the challenge");
      assert.equal(Number((await pool.query("select attempts from admin_account_security_challenges where id=$1", [emailChallenge.id])).rows[0]!.attempts), 0);
      assert.equal((await pool.query("select email from admin_users where id=1")).rows[0]!.email, "schema-test@example.invalid",
        "expired-at-consumption verification leaves the login email unchanged");
      await pool.query("update admin_account_security_challenges set expires_at=clock_timestamp()+interval '1 hour' where id=$1", [emailChallenge.id]);
      await pool.query("update admin_users set totp_last_step=$1 where id=1", [emailStep - 1]);
      await auth.requestEmailChange("newer-owner@example.invalid", "changed password phrase", totpCode(activeTotpSecret, emailStep * 30_000 + 1_000), {
        method: "POST", headers: { ...postRequest().headers, authorization: `Bearer ${changedPasswordSession.sessionToken}`, "x-csrf-token": changedPasswordSession.csrfToken },
      });
      await assert.rejects(auth.verifyEmailChange(verifyToken, postRequest()), /Unauthorized/, "superseded verification cannot be replayed");
      const currentEmailChallenge = (await pool.query<{ id: string }>("select id from admin_account_security_challenges where purpose='email_verification' and revoked_at is null order by created_at desc limit 1")).rows[0]!;
      const currentEmail = await auth.resolveAccountSecurityEmail(currentEmailChallenge.id);
      const currentVerifyToken = /#token=([A-Za-z0-9_-]{43})/.exec(currentEmail!.html)![1]!;
      await pool.query(`insert into email_outbox(idempotency_key,event_type,recipient,payload,status)
        values ('cod477:email-change-pending-test','admin_order.paid','schema-test@example.invalid','{"customerName":"Guest fixture"}','pending'),
               ('cod477:email-change-processing-test','admin_order.paid','schema-test@example.invalid','{"customerName":"Guest fixture"}','processing')`);
      const verifyRace = await Promise.allSettled([auth.verifyEmailChange(currentVerifyToken, postRequest()), auth.verifyEmailChange(currentVerifyToken, postRequest())]);
      assert.equal(verifyRace.filter((entry) => entry.status === "fulfilled").length, 1, "concurrent email verification can be consumed only once");
      assert.equal((await pool.query("select email from admin_users where id=1")).rows[0]!.email, "newer-owner@example.invalid");
      assert.deepEqual((await pool.query<{ idempotency_key: string; status: string }>(
        "select idempotency_key,status from email_outbox where idempotency_key like 'cod477:email-change-%' order by idempotency_key")).rows,
        [{ idempotency_key: "cod477:email-change-pending-test", status: "cancelled" }, { idempotency_key: "cod477:email-change-processing-test", status: "cancelled" }],
        "verified owner email changes cancel queued paid-order notices addressed to the superseded email");
      await assert.rejects(auth.authenticate({ method: "GET", headers: { authorization: `Bearer ${changedPasswordSession.sessionToken}` } }, false), /Unauthorized/,
        "verified email change revokes the current session and forces sign-in again");
      const securityEvents = (await pool.query<{ event_type: string }>("select event_type from email_outbox where event_type like 'admin.account_security.%'")).rows.map((row) => row.event_type);
      assert.ok(securityEvents.includes("admin.account_security.password_changed"));
      assert.ok(securityEvents.includes("admin.account_security.password_recovered"));
      assert.ok(securityEvents.includes("admin.account_security.email_changed"));
      // Keep the following operator-recovery assertions independent of the temporary account mutations above.
      await pool.query("update admin_users set email='schema-test@example.invalid',password_hash=$1 where id=1", [await hashPassword(ownerPassword)]);
    });

    await pool.query("update admin_users set disabled_at=clock_timestamp() where id=1");
    const operatorEnv = {
      DATABASE_URL: connectionString,
      ADMIN_OPERATOR_ID: "test-operator",
      ADMIN_OPERATOR_VERIFICATION_ID: "verification-record-123",
      ADMIN_AUTH_ENCRYPTION_KEYS: env.ADMIN_AUTH_ENCRYPTION_KEYS,
      ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
    } as NodeJS.ProcessEnv;
    const stateBeforeOperatorFailure = (await pool.query("select password_hash,credential_version,mfa_state,disabled_at from admin_users where id=1")).rows[0];
    const recoveryCodesBeforeOperatorFailure = Number((await pool.query("select count(*)::int as count from admin_recovery_codes")).rows[0]!.count);
    const grantsBeforeOperatorFailure = Number((await pool.query("select count(*)::int as count from admin_mfa_recovery_grants")).rows[0]!.count);
    const pipedOperatorRun = runApiScript("maintenance/operator-admin-recovery.ts", operatorEnv);
    assert.equal(pipedOperatorRun.status, 1, "operator recovery refuses piped/non-interactive secret output");
    assert.match(pipedOperatorRun.stderr, /interactive controlled terminal/);
    assert.deepEqual((await pool.query("select password_hash,credential_version,mfa_state,disabled_at from admin_users where id=1")).rows[0], stateBeforeOperatorFailure,
      "interactive-output enforcement happens before database mutation");
    await pool.query(`create or replace function reject_operator_recovery_audit() returns trigger language plpgsql as $$ begin if new.action='admin.operator_recovery' then raise exception 'simulated operator audit failure'; end if; return new; end; $$`);
    await pool.query("create trigger reject_operator_recovery_audit before insert on audit_events for each row execute function reject_operator_recovery_audit()");
    try {
      await assert.rejects(performOperatorRecovery(pool, operatorEnv), /simulated operator audit failure/);
    } finally {
      await pool.query("drop trigger reject_operator_recovery_audit on audit_events");
      await pool.query("drop function reject_operator_recovery_audit()");
    }
    const stateAfterOperatorFailure = (await pool.query("select password_hash,credential_version,mfa_state,disabled_at from admin_users where id=1")).rows[0];
    assert.deepEqual(stateAfterOperatorFailure, stateBeforeOperatorFailure, "operator audit failure rolls back the credential reset");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_recovery_codes")).rows[0]!.count), recoveryCodesBeforeOperatorFailure);
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_mfa_recovery_grants")).rows[0]!.count), grantsBeforeOperatorFailure);

    const operatorCredentials = await performOperatorRecovery(pool, operatorEnv);
    assert.deepEqual(Object.keys(operatorCredentials).sort(), ["recoveryGrantCsrf", "recoveryGrantToken"],
      "the operator recovery harness never returns the generated password");
    const operatorState = await pool.query<{ mfa_state: string; disabled_at: Date | null; credential_version: number }>(
      "select mfa_state,disabled_at,credential_version from admin_users where id=1",
    );
    assert.equal(operatorState.rows[0]!.mfa_state, "recovery_pending");
    assert.ok(operatorState.rows[0]!.credential_version > 1, "operator recovery invalidates all prior credential versions");
    assert.ok(operatorState.rows[0]!.disabled_at, "operator recovery never re-enables a disabled owner");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_mfa_recovery_grants where admin_user_id=1 and consumed_at is null and revoked_at is null")).rows[0]!.count), 1,
      "operator recovery creates an explicit expiring enrollment grant");
    const operatorAudit = await pool.query<{ details: { operatorId: string; verificationId: string } }>(
      "select details from audit_events where action='admin.operator_recovery' order by occurred_at desc limit 1",
    );
    assert.equal(operatorAudit.rows[0]!.details.operatorId, "test-operator");
    assert.equal(operatorAudit.rows[0]!.details.verificationId, "verification-record-123");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_auth_challenges")).rows[0]!.count), 0,
      "operator recovery invalidates existing password and MFA challenges");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where revoked_at is null")).rows[0]!.count), 0,
      "operator recovery revokes all existing sessions");
    const grantToken = operatorCredentials.recoveryGrantToken;
    const grantCsrf = operatorCredentials.recoveryGrantCsrf;
    assert.match(grantToken, /^[A-Za-z0-9_-]{43}$/);
    assert.match(grantCsrf, /^[A-Za-z0-9_-]{43}$/);
    assert.equal((await pool.query("select requires_password_setup from admin_mfa_recovery_grants where token_hash=$1", [createHash("sha256").update(grantToken).digest("hex")])).rows[0]!.requires_password_setup, true,
      "operator grants require the owner to choose a password at confirmation");
    const operatorGrantRequest = {
      method: "POST",
      headers: { ...postRequest(grantCsrf).headers, authorization: `Recovery ${grantToken}` },
    };
    await assert.rejects(auth.getRecoveryEnrollment(operatorGrantRequest), /Unauthorized/,
      "the operator grant cannot be used while the owner remains disabled");
    await pool.query("update admin_users set disabled_at=null where id=1");
    await pool.query("delete from admin_auth_rate_limits");
    const operatorEnrollment = await auth.getRecoveryEnrollment(operatorGrantRequest) as { totpSecret: string; requiresPasswordSetup: boolean };
    assert.equal(operatorEnrollment.requiresPasswordSetup, true, "owner UI is told to collect a password only for the operator grant");
    await assert.rejects(auth.completeRecoveryEnrollment(
      totpCode(operatorEnrollment.totpSecret), undefined,
      { ...operatorGrantRequest, method: "POST" },
    ), /Unauthorized/, "operator recovery grant cannot activate MFA without a new owner-selected password");
    await assert.rejects(auth.completeRecoveryEnrollment(
      totpCode(operatorEnrollment.totpSecret), "short7!",
      { ...operatorGrantRequest, method: "POST" },
    ), /Unauthorized/, "operator recovery rejects a weak owner-selected password");
    assert.equal((await pool.query("select mfa_state from admin_users where id=1")).rows[0]!.mfa_state, "recovery_pending");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where revoked_at is null")).rows[0]!.count), 0);
    const ownerChosenPassword = "owner-selected replacement password";
    const operatorEnrolled = await auth.completeRecoveryEnrollment(
      totpCode(operatorEnrollment.totpSecret),
      ownerChosenPassword,
      { ...operatorGrantRequest, method: "POST" },
    ) as { sessionToken: string; recoveryCodes: string[] };
    assert.equal(operatorEnrolled.recoveryCodes.length, 10, "the operator grant is restricted until TOTP confirmation");
    assert.equal((await pool.query("select mfa_state from admin_users where id=1")).rows[0]!.mfa_state, "active");
    assert.equal(Number((await pool.query("select count(*)::int as count from admin_sessions where revoked_at is null")).rows[0]!.count), 1);
    await assert.rejects(auth.login("schema-test@example.invalid", ownerPassword, postRequest()), /Unauthorized/,
      "the previous owner password is invalid after full operator recovery");
    const ownerSelectedLogin = await auth.login("schema-test@example.invalid", ownerChosenPassword, postRequest()) as { challengeToken: string; challengeCsrfToken: string };
    assert.ok(ownerSelectedLogin.challengeToken, "only the owner-selected password can start login after operator recovery");
  });
  const policyService = new PolicyService(db);
  const historicalPolicyContent = await readFile(new URL(`../../../../${INITIAL_POLICY_FILE_PATH}`, import.meta.url), "utf8");
  await assert.rejects(policyService.activateInitialPolicy(historicalPolicyContent), { status: 409 },
    "the preserved hash-pinned single policy can no longer be activated");
  const approvedPolicyContent = serializePolicyBundle(await Promise.all(POLICY_DOCUMENTS.map(async ({ slug }) => ({
    slug,
    content: await readFile(new URL(`../../../../docs/policies/${slug}.md`, import.meta.url), "utf8"),
  }))));
  const policyHash = createHash("sha256").update(approvedPolicyContent).digest("hex");
  const { rows: initialPolicyRows } = await pool.query<{ id: string }>(
    "insert into policy_versions(version_number,content,content_sha256,published_by) values(1,$1,$2,1) returning id",
    [approvedPolicyContent, policyHash],
  );
  const policyId = initialPolicyRows[0]!.id;
  await pool.query("insert into active_policy(id,policy_version_id,activated_by) values(1,$1,1)", [policyId]);
  assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count), 1);
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.initial_%'")).rows[0]!.count), 0,
    "test setup does not record the retired source as active policy provenance");
  assert.equal(INITIAL_POLICY_SOURCE_PATH, "docs/business-policy.md", "the approved commit retains its original source path");
  assert.equal(INITIAL_POLICY_SOURCE_COMMIT, "bb51f71413b67dd90f2331c98768c223bd05dd77");
  assert.equal(INITIAL_POLICY_CONTENT_SHA256, "8a49586dfced74433b143b398240b7cebde6bb8bb0bbeb158cee27d9e2e7966b");
  await assert.rejects(policyService.activateInitialPolicy(`${historicalPolicyContent}Changed`), { status: 409 });
  const { rows: categoryRows } = await pool.query<{ id: string }>(
    "insert into product_categories (slug, name) values ('test-category', 'Test category') returning id",
  );
  const { rows: productRows } = await pool.query<{ id: string }>(
    "insert into products (category_id, slug, name) values ($1, 'test-product', 'Test product') returning id",
    [categoryRows[0]!.id],
  );
  const { rows: variantRows } = await pool.query<{ id: string }>(
    "insert into product_variants (product_id, sku, size, color, price_kobo) values ($1, 'TEST-1', 'M', 'Black', 2500) returning id",
    [productRows[0]!.id],
  );

  await assert.rejects(
    pool.query("insert into variant_stock (variant_id, on_hand, reserved) values ($1, -1, 0)", [variantRows[0]!.id]),
    { code: "23514" },
    "negative stock must be rejected",
  );
  await pool.query("insert into variant_stock (variant_id, on_hand, reserved) values ($1, 5, 1)", [variantRows[0]!.id]);
  const { rows: reservationCheckoutRows } = await pool.query<{ id: string }>(
    "insert into checkout_attempts (idempotency_key, status, policy_version_id, product_total_kobo) values ('catalogue-reservation-guard', 'priced', $1, 2500) returning id",
    [policyId],
  );
  await pool.query(
    "insert into stock_reservations (checkout_attempt_id, variant_id, quantity, status) values ($1, $2, 1, 'active')",
    [reservationCheckoutRows[0]!.id, variantRows[0]!.id],
  );
  let reservationsBeforeCatalogue = (await pool.query("select * from stock_reservations order by id")).rows;

  const catalogue = new CatalogueService(drizzle(pool, { schema: commerceSchema }));
  await assert.rejects(catalogue.prepareProductDeletion(productRows[0]!.id), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "products referenced by inventory reservations cannot be deleted");
  assert.equal((await pool.query("select deletion_state from products where id=$1", [productRows[0]!.id])).rows[0]?.deletion_state, "active",
    "a blocked deletion does not archive or fence a product with a reservation");
  await assert.rejects(catalogue.adminVariantUpdate(variantRows[0]!.id, { sku: "TEST-RENAMED" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "reserved variants must reject identity changes");
  await assert.rejects(catalogue.adminVariantUpdate(variantRows[0]!.id, { onHand: 0 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "on-hand stock cannot fall below reserved stock");
  await assert.rejects(catalogue.adminVariantUpdate(variantRows[0]!.id, { onHand: -1 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "negative on-hand stock is invalid");
  await catalogue.adminVariantUpdate(variantRows[0]!.id, { onHand: 6 });
  assert.equal((await pool.query("select on_hand,reserved from variant_stock where variant_id=$1", [variantRows[0]!.id])).rows[0]!.reserved, 1,
    "accepted stock adjustments preserve reserved quantity");

  const childCategory = await catalogue.adminCategoryCreate({ slug: "test-child-category", name: "Test child category", parentId: categoryRows[0]!.id });
  await catalogue.adminCategoryUpdate(childCategory.id as string, { name: "Updated child category" });
  const overlapProduct = await catalogue.adminProductCreate({ categoryId: childCategory.id as string, slug: "reservation-delete-overlap", name: "Reservation delete overlap" });
  await catalogue.adminProductStatus(overlapProduct.id as string, "published");
  const overlapVariant = await catalogue.adminVariantCreate(overlapProduct.id as string, { sku: "RESERVATION-DELETE-OVERLAP", size: "M", color: "Olive", priceKobo: 10000 });
  await catalogue.adminVariantUpdate(overlapVariant.id as string, { onHand: 1 });
  const overlapCheckout = (await pool.query<{ id: string }>(
    "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'priced',$2,10000) returning id",
    [`reservation-delete-overlap-${randomUUID()}`, policyId],
  )).rows[0]!;
  const inventory = new InventoryReservationService(db);
  let releaseReservation!: () => void;
  let reservationLocked!: () => void;
  const reservationCommitted = new Promise<void>((resolve) => { reservationLocked = resolve; });
  const reservationGate = new Promise<void>((resolve) => { releaseReservation = resolve; });
  const reservationWrite = db.transaction(async (tx) => {
    await inventory.reserveInTransaction(tx, overlapCheckout.id, [{ variantId: overlapVariant.id as string, quantity: 1 }]);
    reservationLocked();
    await reservationGate;
  }).catch((error: unknown) => { reservationLocked(); throw error; });
  let deletionWhileCheckoutFinishes: Promise<unknown> | null = null;
  try {
    await reservationCommitted;
    deletionWhileCheckoutFinishes = catalogue.prepareProductDeletion(overlapProduct.id as string).then(() => null, (error: unknown) => error);
    await waitForLockWaiters(pool, 1, "from products where id=$1 for update");
  } finally {
    releaseReservation();
    await reservationWrite;
    if (deletionWhileCheckoutFinishes) await deletionWhileCheckoutFinishes;
  }
  const overlapDeleteError = await deletionWhileCheckoutFinishes!;
  assert.equal(typeof overlapDeleteError === "object" && overlapDeleteError !== null && "getStatus" in overlapDeleteError && (overlapDeleteError as { getStatus(): number }).getStatus(), 409,
    "product deletion waits for an active checkout reservation and then preserves its history");
  assert.equal((await pool.query("select deletion_state from products where id=$1", [overlapProduct.id])).rows[0]?.deletion_state, "active");
  assert.equal((await pool.query("select reserved from variant_stock where variant_id=$1", [overlapVariant.id])).rows[0]?.reserved, 1);
  reservationsBeforeCatalogue = (await pool.query("select * from stock_reservations order by id")).rows;
  const hierarchyRoot = await catalogue.adminCategoryCreate({ slug: "hierarchy-root", name: "Hierarchy root" });
  const hierarchyChild = await catalogue.adminCategoryCreate({ slug: "hierarchy-child", name: "Hierarchy child", parentId: hierarchyRoot.id });
  const otherHierarchyRoot = await catalogue.adminCategoryCreate({ slug: "other-hierarchy-root", name: "Other hierarchy root" });
  await assert.rejects(catalogue.adminCategoryUpdate(hierarchyRoot.id as string, { parentId: otherHierarchyRoot.id as string }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "a primary category with existing children cannot be nested and create a new third level");
  await assert.rejects(catalogue.adminCategoryCreate({ slug: "hierarchy-grandchild", name: "Hierarchy grandchild", parentId: hierarchyChild.id }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "the admin hierarchy cannot create a subcategory inside a subcategory");
  const legacyGrandchildId = randomUUID();
  await pool.query("insert into product_categories(id,name,slug,parent_id) values($1,'Legacy grandchild','legacy-grandchild',$2)", [legacyGrandchildId,hierarchyChild.id]);
  assert.equal((await catalogue.adminSubcategories(hierarchyChild.id as string)).some((item) => item.id === legacyGrandchildId), true,
    "existing deeper category data remains visible from its parent detail page");
  const manageableGrandchild = await catalogue.adminCategoryUpdate(legacyGrandchildId, { name: "Managed legacy grandchild" });
  assert.equal(manageableGrandchild.name, "Managed legacy grandchild", "existing deeper categories remain editable without allowing new ones");
  const categoryIdWithLetters = `aaaaaaaa-aaaa-4aaa-8aaa-${randomUUID().slice(-12)}`;
  await pool.query("insert into product_categories(id,name,slug) values($1,'Uppercase UUID category',$2)", [categoryIdWithLetters, `uppercase-uuid-${categoryIdWithLetters}`]);
  const uppercaseUuidProduct = (await pool.query<{ id: string }>(
    "insert into products(category_id,slug,name,status) values($1,$2,'Uppercase UUID product','archived') returning id",
    [categoryIdWithLetters, `uppercase-uuid-product-${categoryIdWithLetters}`],
  )).rows[0]!;
  const uppercaseUuidUpdate = await catalogue.adminProductUpdate(uppercaseUuidProduct.id, { categoryId: categoryIdWithLetters.toUpperCase(), name: "Retained uppercase UUID assignment" });
  assert.equal(uppercaseUuidUpdate.categoryId, categoryIdWithLetters, "uppercase UUID text for the stored primary assignment is treated as the same category");
  await assert.rejects(catalogue.adminProductCreate({ categoryId: hierarchyRoot.id, slug: "hierarchy-root-product", name: "Hierarchy root product" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "products cannot be assigned directly to a primary category");
  const legacyPrimaryProduct = (await pool.query<{ id: string }>(
    "insert into products(category_id,slug,name,status) values($1,'legacy-primary-category-product','Legacy primary category product','archived') returning id",
    [hierarchyRoot.id],
  )).rows[0]!;
  const legacyEdit = await catalogue.adminProductUpdate(legacyPrimaryProduct.id, { categoryId: hierarchyRoot.id as string, name: "Legacy primary product updated" });
  assert.equal(legacyEdit.categoryId, hierarchyRoot.id, "an existing primary assignment can be retained while editing without inventing a subcategory mapping");
  await catalogue.adminProductStatus(legacyPrimaryProduct.id, "draft");
  await assert.rejects(catalogue.adminProductStatus(legacyPrimaryProduct.id, "published"), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "legacy products assigned to a primary category cannot be newly published");
  await pool.query("insert into products(category_id,slug,name,status) values($1,'legacy-published-primary-product','Legacy published primary product','published')", [hierarchyRoot.id]);
  const hierarchyProduct = await catalogue.adminProductCreate({ categoryId: hierarchyChild.id as string, slug: "hierarchy-child-product", name: "hierarchy-child-product" });
  await catalogue.adminProductStatus(hierarchyProduct.id as string, "published");
  await assert.rejects(catalogue.adminCategoryUpdate(hierarchyChild.id as string, { parentId: null }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "a category with assigned products cannot be promoted into a primary category");
  const rootProducts = await catalogue.productsPublic({ category: "hierarchy-root", limit: "100" });
  assert.deepEqual(rootProducts.data.map((product) => product.slug).sort(), [
    "hierarchy-child-product", "legacy-published-primary-product",
  ], "selecting a primary category includes products assigned to all active descendants");
  const childProducts = await catalogue.productsPublic({ category: "hierarchy-child", limit: "100" });
  assert.deepEqual(childProducts.data.map((product) => product.slug).sort(), [
    "hierarchy-child-product",
  ], "selecting a subcategory includes its products");
  await assert.rejects(catalogue.adminCategoryUpdate(categoryRows[0]!.id, { parentId: childCategory.id }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "category hierarchy updates must reject cycles");
  await assert.rejects(catalogue.adminCategoryCreate({ slug: "test-child-category", name: "Duplicate category" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "category slug conflicts map to 409");
  const concurrentA = await catalogue.adminCategoryCreate({ slug: "concurrent-a", name: "Concurrent A" });
  const concurrentB = await catalogue.adminCategoryCreate({ slug: "concurrent-b", name: "Concurrent B" });
  const cycleResults = await Promise.allSettled([
    catalogue.adminCategoryUpdate(concurrentA.id as string, { parentId: concurrentB.id }),
    catalogue.adminCategoryUpdate(concurrentB.id as string, { parentId: concurrentA.id }),
  ]);
  assert.equal(cycleResults.filter((result) => result.status === "fulfilled").length, 1, "serialized category updates prevent concurrent cycles");
  assert.equal(cycleResults.filter((result) => result.status === "rejected").length, 1);
  const inactiveParent = await catalogue.adminCategoryCreate({ slug: "inactive-parent", name: "Inactive parent", isActive: false });
  const inactiveChild = await catalogue.adminCategoryCreate({ slug: "active-child-inactive-parent", name: "Active child", parentId: inactiveParent.id });

  const secondCategory = await catalogue.adminCategoryCreate({ slug: "test-category-2", name: "Test category 2", sortOrder: 1 });
  const secondSubcategory = await catalogue.adminCategoryCreate({ slug: "test-category-2-sub", name: "Test category 2 subcategory", parentId: secondCategory.id });
  const secondProduct = await catalogue.adminProductCreate({ categoryId: secondSubcategory.id, slug: "test-product-2", name: "Test product 2" });
  await assert.rejects(catalogue.adminProductUpdate(secondProduct.id as string, { categoryId: secondCategory.id as string }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 400,
    "products cannot be moved directly to a primary category");
  await catalogue.adminProductUpdate(secondProduct.id as string, { name: "Updated product 2", description: "Updated through catalogue service" });
  await catalogue.adminProductStatus(secondProduct.id as string, "published");
  const secondVariant = await catalogue.adminVariantCreate(secondProduct.id as string, { sku: "TEST-PUB-2", size: "S", color: "Blue", priceKobo: 1800 });
  await pool.query("delete from variant_stock where variant_id=$1", [secondVariant.id]);
  await catalogue.adminVariantUpdate(secondVariant.id as string, { onHand: 3 });
  const deletableProduct = await catalogue.adminProductCreate({ categoryId: secondSubcategory.id, slug: "deletable-product", name: "Deletable product" });
  const deletableVariant = await catalogue.adminVariantCreate(deletableProduct.id as string, { sku: "TEST-DELETE-1", size: "One size", color: "Black", priceKobo: 900 });
  await catalogue.adminVariantUpdate(deletableVariant.id as string, { onHand: 2 });
  await catalogue.prepareProductDeletion(deletableProduct.id as string);
  await catalogue.finishProductDeletion(deletableProduct.id as string, 1);
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='catalog.product.deleted' and entity_id=$1", [deletableProduct.id])).rows[0]!.count), 1,
    "product deletion is audited in the transaction that removes its database rows");
  await assert.rejects(catalogue.adminProduct(deletableProduct.id as string), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 404,
    "products without commerce history can be deleted");
  const emptyVariant = await catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-EMPTY-STOCK", size: "M", color: "Blue", priceKobo: 2300 });
  const availableDifferentSize = await catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-L-BLUE", size: "L", color: "Blue", priceKobo: 2600 });
  await catalogue.adminVariantUpdate(availableDifferentSize.id as string, { onHand: 2 });
  await assert.rejects(catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-1", size: "XL", color: "Blue", priceKobo: 2200 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && "getResponse" in error &&
    (error as { getStatus(): number }).getStatus() === 409 &&
    JSON.stringify((error as { getResponse(): unknown }).getResponse()).includes("SKU_CONFLICT"),
    "duplicate SKU conflicts carry the SKU-specific conflict code");
  await assert.rejects(catalogue.adminVariantCreate(productRows[0]!.id, { sku: "TEST-DUPLICATE-PAIR", size: "M", color: "Black", priceKobo: 2200 }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && "getResponse" in error &&
    (error as { getStatus(): number }).getStatus() === 409 &&
    JSON.stringify((error as { getResponse(): unknown }).getResponse()).includes("VARIANT_OPTIONS_CONFLICT"),
    "duplicate product size/colour pairs carry a distinct conflict code");
  await catalogue.adminProductUpdate(productRows[0]!.id, { categoryId: childCategory.id as string });
  await catalogue.adminProductStatus(productRows[0]!.id, "published");
  const draftProduct=await catalogue.adminProductCreate({categoryId:childCategory.id as string,slug:"draft-hidden-product",name:"Draft hidden product"});
  const inactiveProduct=await catalogue.adminProductCreate({categoryId:inactiveChild.id,slug:"inactive-category-product",name:"Inactive category product"});
  await catalogue.adminProductStatus(inactiveProduct.id as string,"published");
  await assert.rejects(catalogue.adminProductCreate({ categoryId: childCategory.id as string, slug: "test-product", name: "Duplicate product" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "product slug conflicts map to 409");
  await assert.rejects(catalogue.adminProductStatus(productRows[0]!.id, "draft"), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "invalid product lifecycle transitions map to 409");
  const categoryPage1 = await catalogue.categoriesPublic({ limit: "1" });
  assert.ok(categoryPage1.nextCursor);
  assert.ok(categoryPage1.nextCursor.length<=512);
  const categoryPage2 = await catalogue.categoriesPublic({ limit: "1", cursor: categoryPage1.nextCursor! });
  assert.equal(categoryPage1.data[0]!.slug === categoryPage2.data[0]!.slug, false);
  const categories = await catalogue.categoriesPublic({ limit: "100" });
  assert.equal(categories.data.find((c) => c.slug === "active-child-inactive-parent")?.parentSlug, "inactive-parent",
    "a child keeps its parent relationship instead of appearing as a primary category when the parent is inactive");
  const roundTripNamePages = async (categorySlug: string, name: string, productSlugs: string[]) => {
    const category = await catalogue.adminCategoryCreate({ slug: categorySlug, name: categorySlug });
    const subcategory = await catalogue.adminCategoryCreate({ slug: `${categorySlug}-items`, name: `${categorySlug} items`, parentId: category.id });
    for (const slug of productSlugs) {
      const product = await catalogue.adminProductCreate({ categoryId: subcategory.id, slug, name });
      await catalogue.adminProductStatus(product.id as string, "published");
    }
    const visited: string[] = [];
    let cursor: string | undefined;
    let firstCursor: string | undefined;
    for (let index = 0; index < productSlugs.length; index++) {
      const page = await catalogue.productsPublic({
        limit: "1",
        category: categorySlug,
        sort: "name_asc",
        ...(cursor ? { cursor } : {}),
      });
      assert.equal(page.data.length, 1);
      visited.push(String(page.data[0]!.slug));
      if (index < productSlugs.length - 1) {
        assert.ok(page.nextCursor, "every non-final page issues a continuation cursor");
        assert.ok(page.nextCursor.length <= PRODUCT_CURSOR_MAX_LENGTH);
        const payload = JSON.parse(Buffer.from(page.nextCursor, "base64url").toString("utf8")) as { normalizedName: string; slug: string };
        assert.equal(payload.normalizedName, name.toLowerCase());
        assert.equal(payload.slug, productSlugs[index]);
        if (index === 0) firstCursor = page.nextCursor;
        cursor = page.nextCursor;
      } else {
        assert.equal(page.nextCursor, null, "the final boundary has no continuation cursor");
      }
    }
    assert.deepEqual(visited, productSlugs, "each cursor returns the next name/slug boundary exactly once");
    assert.ok(firstCursor);
    return firstCursor;
  };
  const escapedName = "\u0001".repeat(240);
  const maxSlugGroup = ["a", "b", "c"].map((prefix) => prefix.repeat(180));
  assert.equal(escapedName.length, 240);
  assert.ok(maxSlugGroup.every((slug) => slug.length === 180));
  const escapedCursor = await roundTripNamePages("cursor-escaped-name", escapedName, maxSlugGroup);
  assert.ok(escapedCursor.length > 512, "maximum JSON-escaped names and slugs exceed the former cursor limit");
  const accentedName = "é".repeat(240);
  assert.equal([...accentedName].length, 240);
  await roundTripNamePages("cursor-accented-name", accentedName, ["d", "e"].map((prefix) => prefix.repeat(180)));
  const astralName = "😀".repeat(120);
  assert.equal(astralName.length, 240, "120 astral Unicode characters use the maximum 240 UTF-16 code units");
  assert.equal([...astralName].length, 120);
  await roundTripNamePages("cursor-astral-name", astralName, ["f", "g"].map((prefix) => prefix.repeat(180)));
  const productPage1 = await catalogue.productsPublic({ limit: "1", sort: "price_asc" });
  assert.ok(productPage1.nextCursor);
  assert.ok(productPage1.nextCursor.length<=512);
  assert.equal(JSON.parse(Buffer.from(productPage1.nextCursor!,"base64url").toString("utf8")).minPrice,"1800");
  await pool.query("update product_variants set price_kobo=3500 where id=$1", [secondVariant.id]);
  const productPage2 = await catalogue.productsPublic({ limit: "1", sort: "price_asc", cursor: productPage1.nextCursor! });
  assert.equal(productPage2.data[0]!.slug,"test-product",
    "price pagination continues from the observed boundary after its product price changes");
  assert.equal((await catalogue.productsPublic({ size: "M", color: "Blue", inStock: "true" })).data.length, 0,
    "size, color and availability filters must match the same active variant");
  const visibleProduct = await catalogue.productPublic("test-product");
  assert.equal((visibleProduct.variants as Array<{availability:{status:string}}>).some((v) => v.availability.status === "in_stock"), true);
  assert.equal((visibleProduct.variants as Array<{availability:{status:string}}>).some((v) => v.availability.status === "out_of_stock"), true);
  assert.equal((visibleProduct.variants as Array<{id:string;availability:{status:string}}>).find((v)=>v.id===emptyVariant.id)?.availability.status,"out_of_stock");
  const stockBoundaryProduct = await catalogue.adminProductCreate({
    categoryId: childCategory.id as string,
    slug: "cursor-stock-boundary",
    name: "Cursor stock boundary",
  });
  await catalogue.adminProductStatus(stockBoundaryProduct.id as string, "published");
  await pool.query("update products set published_at=now()+interval '1 day' where id=$1", [stockBoundaryProduct.id]);
  const stockBoundaryVariant = await catalogue.adminVariantCreate(stockBoundaryProduct.id as string, {
    sku: "CURSOR-STOCK-BOUNDARY",
    size: "S",
    color: "Test",
    priceKobo: 1000,
  });
  await catalogue.adminVariantUpdate(stockBoundaryVariant.id as string, { onHand: 1 });
  const stockBeforeSellout = (await pool.query<{ on_hand: number; reserved: number }>(
    "select on_hand,reserved from variant_stock where variant_id=$1",
    [stockBoundaryVariant.id],
  )).rows[0]!;
  const stockPage1=await catalogue.productsPublic({limit:"1",sort:"newest",inStock:"true"});
  assert.ok(stockPage1.nextCursor);
  assert.equal(stockPage1.data[0]!.slug, "cursor-stock-boundary", "isolated fixture is the newest in-stock boundary");
  try {
    await pool.query("update variant_stock set on_hand=reserved where variant_id=$1", [stockBoundaryVariant.id]);
    const stockPage2=await catalogue.productsPublic({limit:"1",sort:"newest",inStock:"true",cursor:stockPage1.nextCursor!});
    assert.ok(stockPage2.data.length>0);
    assert.notEqual(stockBoundaryProduct.slug,stockPage2.data[0]!.slug,
      "availability pagination continues after the boundary product sells out");
  } finally {
    await pool.query("update variant_stock set on_hand=$2 where variant_id=$1", [stockBoundaryVariant.id, stockBeforeSellout.on_hand]);
  }
  const stockAfterSellout = (await pool.query<{ on_hand: number; reserved: number }>(
    "select on_hand,reserved from variant_stock where variant_id=$1",
    [stockBoundaryVariant.id],
  )).rows[0]!;
  assert.deepEqual(stockAfterSellout, stockBeforeSellout, "the isolated stock fixture is restored, including reserved quantity");
  await pool.query("insert into products(category_id,slug,name,status,published_at) values($1,'published-without-variants','Published without variants','published',now())", [categoryRows[0]!.id]);
  assert.deepEqual((await catalogue.productPublic("published-without-variants")).variants, []);
  assert.equal((await catalogue.productsPublic({ q: "Published without variants" })).data[0]?.slug, "published-without-variants",
    "list and detail include published products consistently when none of their variants are active");
  assert.equal((await catalogue.productsPublic({q:"Draft hidden product"})).data.length,0);
  await assert.rejects(catalogue.productPublic("draft-hidden-product"),(error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===404);
  await assert.rejects(catalogue.productPublic("inactive-category-product"),(error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===404);
  const adminPage1 = await catalogue.adminProducts({ limit: "1", status: "published" });
  assert.ok(adminPage1.nextCursor);
  assert.ok(adminPage1.nextCursor.length<=512);
  const adminPage2 = await catalogue.adminProducts({ limit: "1", status: "published", cursor: adminPage1.nextCursor! });
  assert.notEqual(adminPage1.data[0]!.slug, adminPage2.data[0]!.slug);
  assert.equal((await catalogue.adminProducts({ status: "draft" })).data.some((p) => p.slug === draftProduct.slug), true);
  const thumbnailProduct = await catalogue.adminProductCreate({ categoryId: childCategory.id as string, slug: "thumbnail-list-fixture", name: "Thumbnail list fixture" });
  await catalogue.adminProductStatus(thumbnailProduct.id as string, "published");
  await pool.query(
    "insert into product_media(product_id,storage_key,public_url,alt_text,content_type,byte_size,sort_order,storage_state) values($1,$2,$3,$4,$5,$6,$7,$8)",
    [thumbnailProduct.id, "integration/thumbnail-list-fixture.webp", "https://media.example.test/thumbnail-list-fixture.webp", "Fixture thumbnail", "image/webp", 1, 0, "ready"],
  );
  const thumbnailPage = await catalogue.adminProducts({ q: "Thumbnail list fixture" });
  assert.equal(thumbnailPage.data[0]?.thumbnailUrl, "https://media.example.test/thumbnail-list-fixture.webp");
  const relevanceWithoutQuery=await catalogue.productsPublic({limit:"1",sort:"relevance"});
  assert.equal(JSON.parse(Buffer.from(relevanceWithoutQuery.nextCursor!,"base64url").toString("utf8")).sort,"newest",
    "relevance without q normalizes consistently to newest order");
  const relevanceWithoutQueryPage2=await catalogue.productsPublic({limit:"1",sort:"relevance",cursor:relevanceWithoutQuery.nextCursor!});
  assert.notEqual(relevanceWithoutQuery.data[0]!.slug,relevanceWithoutQueryPage2.data[0]!.slug,
    "relevance without q uses the same null-safe newest keyset on the second page");
  await assert.rejects(catalogue.adminProductCreate({categoryId:"00000000-0000-4000-8000-000000000099",slug:"missing-category-product",name:"Missing category"}), (error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===400,
    "missing product category references map to 400");
  await assert.rejects(catalogue.adminVariantCreate("00000000-0000-4000-8000-000000000099",{sku:"MISSING-PRODUCT",size:"S",color:"Black",priceKobo:100}), (error:unknown)=>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus()===404,
    "missing variant product references return 404");

  const { rows: checkoutRows } = await pool.query<{ id: string }>(
    "insert into checkout_attempts (idempotency_key, status, policy_version_id, product_total_kobo) values ('schema-test-checkout', 'priced', $1, 2500) returning id",
    [policyId],
  );
  const { rows: orderRows } = await pool.query<{ id: string }>(
    "insert into orders (checkout_attempt_id, order_reference, customer_name, customer_email, customer_phone, delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at) values ($1, 'TEST-ORDER-1', 'Test buyer', 'buyer@example.invalid', '+2340000000000', '{\"line1\":\"Test street\",\"city\":\"Lagos\",\"state\":\"Lagos\",\"country\":\"NG\"}'::jsonb, 2500, $2, 'test policy', now()) returning id",
    [checkoutRows[0]!.id, policyId],
  );
  const fulfilment = new FulfilmentService(pool);
  await assert.rejects(fulfilment.transition("TEST-ORDER-1", "processing", 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "unpaid orders cannot enter fulfilment");
  await pool.query(`insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,provider_amount,provider_amount_paid,provider_currency,provider_amount_unit,provider_reference,provider_session_id,confirmed_at)
    values($1,'fulfilment-authoritative-payment','bachs','succeeded',2500,'25.00','25.00','NGN','decimal_ngn','verified-reference','verified-session',clock_timestamp())`, [orderRows[0]!.id]);
  await pool.query("update orders set order_status='on_hold' where id=$1", [orderRows[0]!.id]);
  await assert.rejects(fulfilment.transition("TEST-ORDER-1", "processing", 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "a succeeded attempt cannot bypass the on_hold order safeguard");
  await pool.query("update orders set order_status='cancelled' where id=$1", [orderRows[0]!.id]);
  await assert.rejects(fulfilment.transition("TEST-ORDER-1", "processing", 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "a succeeded attempt cannot bypass the cancelled order safeguard");
  await pool.query("update orders set order_status='paid' where id=$1", [orderRows[0]!.id]);
  await pool.query("update payment_attempts set status='disputed' where order_id=$1 and provider='bachs'", [orderRows[0]!.id]);
  await assert.rejects(fulfilment.transition("TEST-ORDER-1", "processing", 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "disputed Bachs attempts cannot authorize fulfilment");
  await pool.query("update payment_attempts set status='succeeded' where order_id=$1 and provider='bachs'", [orderRows[0]!.id]);
  const authoritativeAttemptId = (await pool.query<{ id: string }>("select id from payment_attempts where order_id=$1 and provider='bachs'", [orderRows[0]!.id])).rows[0]!.id;
  await pool.query("insert into refund_requests(payment_attempt_id,idempotency_key,amount_kobo,requested_by,status) values($1,'fulfilment-active-refund',1000,1,'requested')", [authoritativeAttemptId]);
  await assert.rejects(fulfilment.transition("TEST-ORDER-1", "processing", 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "an active product refund blocks outbound fulfilment even after payment success");
  await pool.query("update refund_requests set status='failed' where idempotency_key='fulfilment-active-refund'");
  await assert.rejects(fulfilment.createQuote("TEST-ORDER-1", { amountKobo: 0 }, 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 422,
    "zero-kobo delivery quotes are rejected");
  await assert.rejects(fulfilment.createQuote("MISSING-ORDER", { amountKobo: 100 }, 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 404,
    "delivery quotes cannot be created for missing orders");
  await assert.rejects(fulfilment.quoteHistory("MISSING-ORDER"), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 404,
    "quote history rejects missing orders");
  await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { status: "paid" }, 1);
  const ownerOrders = new AdminOrdersService(pool);
  assert.equal((await fulfilment.read("TEST-ORDER-1")).latestDeliveryPayment?.status, "paid",
    "an unlinked pre-quote observation is readable in fulfilment");
  assert.equal((await ownerOrders.get("TEST-ORDER-1")).deliveryPaymentStatus, "paid",
    "owner order and fulfilment reads agree before quote history exists");
  const firstQuote = await fulfilment.createQuote("TEST-ORDER-1", { amountKobo: 125000, notes: "Courier" }, 1);
  const secondQuote = await fulfilment.createQuote("TEST-ORDER-1", { amountKobo: 150000 }, 1);
  assert.equal(secondQuote.currency, "NGN", "delivery quote currency is always NGN");
  assert.equal(secondQuote.amountKobo, "150000", "quotes store positive integer kobo values");
  assert.equal((await pool.query("select status from delivery_quotes where id=$1", [firstQuote.id])).rows[0]!.status, "superseded");
  assert.equal((await fulfilment.quoteHistory("TEST-ORDER-1")).data[0]!.id, secondQuote.id,
    "quote history sorts by insertion time after order-lock acquisition");
  assert.equal((await fulfilment.read("TEST-ORDER-1")).latestDeliveryPayment, null,
    "unlinked pre-quote history does not carry into a new quote");
  assert.equal((await ownerOrders.get("TEST-ORDER-1")).deliveryPaymentStatus, "unpaid",
    "owner order projection starts a replacement quote unpaid");
  await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: secondQuote.id, status: "unpaid" }, 1);
  for (const status of ["paid", "refunded"] as const) {
    await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: secondQuote.id, status }, 1),
      (error: unknown) => hasApiError(error, 409, "DELIVERY_QUOTE_NOT_ACCEPTED"),
      `${status} observations on the current quoted record still require acceptance`);
  }
  await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { status: "unpaid" }, 1), (error: unknown) =>
    hasApiError(error, 409, "DELIVERY_PAYMENT_QUOTE_REQUIRED"),
    "unlinked events are rejected after quote history exists");
  await fulfilment.updateQuote("TEST-ORDER-1", secondQuote.id, "accepted", 1);
  const { rows: otherCheckoutRows } = await pool.query<{ id: string }>(
    "insert into checkout_attempts (idempotency_key, status, policy_version_id, product_total_kobo) values ('schema-test-checkout-other', 'priced', $1, 2500) returning id", [policyId]);
  await pool.query("insert into orders (checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at) values($1,'TEST-ORDER-OTHER','Other buyer','other@example.invalid','+2340000000001','{}'::jsonb,2500,$2,'test policy',now())", [otherCheckoutRows[0]!.id, policyId]);
  const otherOrderQuote = await fulfilment.createQuote("TEST-ORDER-OTHER", { amountKobo: 100 }, 1);
  await assert.rejects(fulfilment.updateQuote("TEST-ORDER-1", randomUUID(), "accepted", 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 404,
    "quote status cannot be changed with a missing quote reference");
  await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: randomUUID(), status: "paid" }, 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 422,
    "manual payment cannot reference an unknown quote");
  await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: otherOrderQuote.id, status: "paid" }, 1), (error: unknown) =>
    hasApiError(error, 422, "DELIVERY_QUOTE_ORDER_MISMATCH"),
    "manual payment cannot attach a quote belonging to a different order");
  await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: firstQuote.id, status: "paid" }, 1), (error: unknown) =>
    hasApiError(error, 409, "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT"),
    "a superseded quote is rejected even when paid would also require acceptance");
  for (const status of ["unpaid", "paid", "waived", "refunded"] as const) {
    await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: firstQuote.id, status }, 1),
      (error: unknown) => hasApiError(error, 409, "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT"),
      `a superseded quote cannot receive a new ${status} observation`);
  }
  await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: secondQuote.id, status: "paid" }, 1);
  const eventCountBeforeDuplicate = Number((await pool.query("select count(*)::int as count from delivery_payment_events where order_id=$1", [orderRows[0]!.id])).rows[0]!.count);
  const uppercaseQuoteId = secondQuote.id.toUpperCase();
  const duplicatePayment = await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: uppercaseQuoteId, status: "paid" }, 1);
  assert.equal(duplicatePayment.unchanged, true);
  assert.equal(Number((await pool.query("select count(*)::int as count from delivery_payment_events where order_id=$1", [orderRows[0]!.id])).rows[0]!.count), eventCountBeforeDuplicate,
    "an identical uppercase-UUID payment replay does not append another event");
  await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: secondQuote.id, status: "unpaid" }, 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "paid delivery observations cannot move backwards to unpaid");
  const newerQuoted = await fulfilment.createQuote("TEST-ORDER-1", { amountKobo: 160000 }, 1);
  const eventCountBeforeStaleWrites = Number((await pool.query("select count(*)::int as count from delivery_payment_events where order_id=$1", [orderRows[0]!.id])).rows[0]!.count);
  const auditCountBeforeStaleWrites = Number((await pool.query("select count(*)::int as count from audit_events where action='delivery_payment.recorded' and details->>'orderReference'='TEST-ORDER-1'")).rows[0]!.count);
  for (const status of ["unpaid", "paid", "waived", "refunded"] as const) {
    await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: secondQuote.id, status }, 1),
      (error: unknown) => hasApiError(error, 409, "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT"),
      `older accepted quote cannot receive a new ${status} observation once the newer quote is active`);
  }
  assert.equal(Number((await pool.query("select count(*)::int as count from delivery_payment_events where order_id=$1", [orderRows[0]!.id])).rows[0]!.count), eventCountBeforeStaleWrites,
    "stale quote rejections create no delivery-payment events");
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='delivery_payment.recorded' and details->>'orderReference'='TEST-ORDER-1'")).rows[0]!.count), auditCountBeforeStaleWrites,
    "stale quote rejections create no delivery-payment audit records");
  const activeScopeRead = await fulfilment.read("TEST-ORDER-1");
  assert.equal(activeScopeRead.latestDeliveryPayment, null,
    "fulfilment does not project the older accepted quote event into the newer quoted scope");
  assert.equal(activeScopeRead.latestDeliveryQuote?.id, newerQuoted.id);
  assert.equal((await ownerOrders.get("TEST-ORDER-1")).deliveryPaymentStatus, "unpaid",
    "owner order projection shows the active newer quote unpaid while its older accepted quote remains paid");
  await fulfilment.updateQuote("TEST-ORDER-1", newerQuoted.id, "declined", 1);
  for (const status of ["unpaid", "waived"] as const) {
    await assert.rejects(fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: newerQuoted.id, status }, 1),
      (error: unknown) => hasApiError(error, 409, "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT"),
      `a declined quote cannot receive a new ${status} observation`);
  }
  const declinedQuote = await fulfilment.createQuote("TEST-ORDER-1", { amountKobo: 175000 }, 1);
  await fulfilment.updateQuote("TEST-ORDER-1", declinedQuote.id, "declined", 1);
  assert.equal((await pool.query("select status from delivery_quotes where id=$1", [declinedQuote.id])).rows[0]!.status, "declined",
    "owners can decline a quoted delivery amount while retaining the quote history");
  await assert.rejects(fulfilment.updateQuote("TEST-ORDER-1", declinedQuote.id, "accepted", 1), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as { getStatus(): number }).getStatus() === 409,
    "declined quotes cannot be accepted later");
  const expectedStateCheckout = (await pool.query<{ id: string }>(
    "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'priced',$2,2500) returning id",
    [`synthetic-expected-state-${randomUUID()}`, policyId],
  )).rows[0]!;
  const expectedStateReference = `C493${randomUUID().replaceAll("-", "").slice(0, 32)}`;
  const expectedStateOrder = (await pool.query<{ id: string }>(
    `insert into orders(checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
     values($1,$2,'Synthetic buyer','synthetic@example.invalid','+2340000000099','{}'::jsonb,2500,$3,'test policy',now()) returning id`,
    [expectedStateCheckout.id, expectedStateReference, policyId],
  )).rows[0]!;
  const expectedAcceptedQuote = await fulfilment.createQuote(expectedStateReference, { amountKobo: 1000 }, 1);
  await fulfilment.updateQuote(expectedStateReference, expectedAcceptedQuote.id, "accepted", 1);
  await fulfilment.recordDeliveryPayment(expectedStateReference, { quoteId: expectedAcceptedQuote.id, status: "paid" }, 1);
  const expectedDeclinedQuote = await fulfilment.createQuote(expectedStateReference, { amountKobo: 1200 }, 1);
  await fulfilment.updateQuote(expectedStateReference, expectedDeclinedQuote.id, "declined", 1);
  const expectedStateRead = await fulfilment.read(expectedStateReference);
  assert.equal(expectedStateRead.latestDeliveryQuote?.id, expectedDeclinedQuote.id);
  assert.equal(expectedStateRead.latestDeliveryQuote?.status, "declined");
  assert.equal(expectedStateRead.latestDeliveryPayment?.quoteId, expectedAcceptedQuote.id,
    "the read response retains the paid event belonging to the older accepted active quote");
  const expectedState = {
    expectedVersion: expectedStateRead.version,
    expectedQuote: { id: expectedDeclinedQuote.id, status: "declined" as const },
    expectedPayment: { id: String(expectedStateRead.latestDeliveryPayment!.id), status: "paid" as const },
  };
  assert.equal((await fulfilment.updateQuote(expectedStateReference, expectedAcceptedQuote.id, "accepted", 1, expectedState)).status, "accepted",
    "expected state from read permits an eligible quote mutation when latest quote is declined and prior accepted quote remains active");
  assert.equal((await fulfilment.recordDeliveryPayment(expectedStateReference, { quoteId: expectedAcceptedQuote.id, status: "paid" }, 1, expectedState)).unchanged, true,
    "the same read-derived expected state permits an unchanged active payment observation");
  await fulfilment.recordDeliveryPayment(expectedStateReference, { quoteId: expectedAcceptedQuote.id, status: "refunded" }, 1);
  await assert.rejects(fulfilment.updateQuote(expectedStateReference, expectedAcceptedQuote.id, "accepted", 1, expectedState),
    (error: unknown) => hasApiError(error, 409, "DELIVERY_PAYMENT_STATE_CONFLICT"),
    "a new active payment observation invalidates the expected state even though the latest quote remains declined");
  await assert.equal((await pool.query<{ id: string }>("select id from orders where id=$1", [expectedStateOrder.id])).rows[0]?.id, expectedStateOrder.id,
    "the delivery expected-state regression fixture persists in PostgreSQL");
  const replacementQuote = await fulfilment.createQuote("TEST-ORDER-1", { amountKobo: 200000 }, 1);
  await fulfilment.updateQuote("TEST-ORDER-1", replacementQuote.id, "accepted", 1);
  assert.equal((await fulfilment.read("TEST-ORDER-1")).latestDeliveryPayment, null,
    "accepting a replacement quote isolates the prior paid/refunded history");
  assert.equal((await ownerOrders.get("TEST-ORDER-1")).deliveryPaymentStatus, "unpaid",
    "owner detail and fulfilment reads agree that the accepted replacement starts unpaid");
  await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: replacementQuote.id, status: "unpaid" }, 1);
  const replacementPaid = await Promise.all([
    fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: replacementQuote.id, status: "paid" }, 1),
    fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: replacementQuote.id, status: "paid" }, 1),
  ]);
  assert.equal(replacementPaid.filter((event) => event.unchanged).length, 1,
    "concurrent identical quote-scoped submissions append one payment observation");
  await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: replacementQuote.id, status: "refunded" }, 1);
  assert.equal((await ownerOrders.get("TEST-ORDER-1")).deliveryPaymentStatus, "refunded",
    "replacement quote supports an independent unpaid/paid/refunded lifecycle");
  const waivedQuote = await fulfilment.createQuote("TEST-ORDER-1", { amountKobo: 210000 }, 1);
  await fulfilment.updateQuote("TEST-ORDER-1", waivedQuote.id, "accepted", 1);
  await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: waivedQuote.id, status: "unpaid" }, 1);
  await fulfilment.recordDeliveryPayment("TEST-ORDER-1", { quoteId: waivedQuote.id, status: "waived" }, 1);
  assert.equal((await ownerOrders.get("TEST-ORDER-1")).deliveryPaymentStatus, "waived",
    "waivers transition within their own accepted quote scope");
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='delivery_quote.created' and entity_type='delivery_quote' and details->>'orderReference'='TEST-ORDER-1'")).rows[0]!.count), 6,
    "each delivery quote creation records an audit event");
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='delivery_payment.recorded' and entity_type='delivery_payment_event' and details->>'orderReference'='TEST-ORDER-1'")).rows[0]!.count), 8,
    "each nonduplicate manual delivery observation records an audit event");
  const paymentAudits = (await pool.query<{ actorAdminId: number; details: { quoteId: string | null; newStatus: string } }>("select actor_admin_id as \"actorAdminId\",details from audit_events where action='delivery_payment.recorded' and details->>'orderReference'='TEST-ORDER-1' order by occurred_at,id")).rows;
  assert.ok(paymentAudits.every(event => event.actorAdminId === 1), "manual delivery audits retain the authenticated owner identity");
  assert.deepEqual(paymentAudits.map(event => event.details.newStatus), ["paid", "unpaid", "paid", "unpaid", "paid", "refunded", "unpaid", "waived"], "manual delivery audits preserve each state observation");
  assert.equal(paymentAudits[0]!.details.quoteId, null, "the initial unlinked event remains explicitly unlinked in audit history");
  assert.deepEqual(paymentAudits.slice(1, 3).map(event => event.details.quoteId), [secondQuote.id, secondQuote.id], "original quote observations retain their quote association");
  assert.deepEqual(paymentAudits.slice(3, 6).map(event => event.details.quoteId), [replacementQuote.id, replacementQuote.id, replacementQuote.id], "replacement quote observations retain their new quote association");
  assert.deepEqual(paymentAudits.slice(6).map(event => event.details.quoteId), [waivedQuote.id, waivedQuote.id], "waiver history retains its own quote association");
  assert.deepEqual((await pool.query("select status from delivery_payment_events where order_id=$1 order by recorded_at,id", [orderRows[0]!.id])).rows.map(row => row.status), ["paid", "unpaid", "paid", "unpaid", "paid", "refunded", "unpaid", "waived"],
    "manual delivery payment records retain their append-only history");
  assert.deepEqual((await pool.query("select status from payment_attempts where order_id=$1 and provider='bachs'", [orderRows[0]!.id])).rows.map(row => row.status), ["succeeded"],
    "off-platform delivery observations do not mutate Bachs product-payment state");
  assert.equal((await pool.query("select product_total_kobo::text as total from orders where id=$1", [orderRows[0]!.id])).rows[0]!.total, "2500",
    "delivery quotes and payment observations do not change the product total");
  const transitions = await Promise.all([
    fulfilment.transition("TEST-ORDER-1", "processing", 1),
    fulfilment.transition("TEST-ORDER-1", "processing", 1),
  ]);
  assert.equal(transitions.filter((row) => row.unchanged).length, 1, "concurrent identical state requests commit one transition and one idempotent replay");
  assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='order.fulfilment.processing'", [orderRows[0]!.id])).rows[0]!.count), 1);
  await assert.rejects(fulfilment.transition("TEST-ORDER-1", "dispatched", 999), { code: "23503" }, "audit FK failure rolls the state update back");
  assert.equal((await pool.query("select fulfilment_status from orders where id=$1", [orderRows[0]!.id])).rows[0]!.fulfilment_status, "processing");
  await fulfilment.transition("TEST-ORDER-1", "dispatched", 1);
  await fulfilment.transition("TEST-ORDER-1", "delivered", 1);
  await fulfilment.transition("TEST-ORDER-1", "returned", 1);
  assert.deepEqual((await pool.query("select action from audit_events where entity_id=$1 and action like 'order.fulfilment.%' order by occurred_at,id", [orderRows[0]!.id])).rows.map(row => row.action), [
    "order.fulfilment.processing", "order.fulfilment.dispatched", "order.fulfilment.delivered", "order.fulfilment.returned",
  ], "valid outbound and return transitions retain ordered audit history");
  const { rows: itemRows } = await pool.query<{ id: string }>(
    "insert into order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot, size_snapshot, color_snapshot, unit_price_kobo, quantity, line_total_kobo) values ($1, $2, $3, 'Test product', 'TEST-1', 'M', 'Black', 2500, 1, 2500) returning id",
    [orderRows[0]!.id, productRows[0]!.id, variantRows[0]!.id],
  );
  const { rows: archivedItemRows }=await pool.query<{id:string}>(
    "insert into order_items(order_id,product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo,quantity,line_total_kobo) values($1,$2,$3,'Archived product','TEST-PUB-2','S','Blue',1800,1,1800) returning id",
    [orderRows[0]!.id,secondProduct.id,secondVariant.id],
  );
  const historicalBeforeArchive=(await pool.query("select product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo from order_items where id=$1",[archivedItemRows[0]!.id])).rows[0];
  await catalogue.adminProductStatus(secondProduct.id as string, "archived");
  assert.equal((await catalogue.productPublic("test-product-2").catch(() => null)), null, "archived products are hidden publicly");
  const historicalAfterArchive=(await pool.query("select product_id,variant_id,product_name_snapshot,sku_snapshot,size_snapshot,color_snapshot,unit_price_kobo from order_items where id=$1",[archivedItemRows[0]!.id])).rows[0];
  assert.deepEqual(historicalAfterArchive,historicalBeforeArchive,"archiving a product preserves historical order item references and snapshots");
  await assert.rejects(catalogue.prepareProductDeletion(secondProduct.id as string), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && "getResponse" in error &&
    (error as { getStatus(): number }).getStatus() === 409 && JSON.stringify((error as { getResponse(): unknown }).getResponse()).includes("PRODUCT_HAS_COMMERCE_HISTORY"),
    "products with order history cannot be deleted");
  await assert.rejects(
    pool.query("update order_items set product_name_snapshot = 'changed' where id = $1", [itemRows[0]!.id]),
    { code: "55000" },
    "order item snapshots must be immutable",
  );
  const reservationsAfterCatalogue = (await pool.query("select * from stock_reservations order by id")).rows;
  assert.deepEqual(reservationsAfterCatalogue,reservationsBeforeCatalogue,
    "catalogue management must preserve every stock reservation field and row identity");
  await assert.rejects(
    pool.query("update policy_versions set content = 'changed' where id = $1", [policyId]),
    { code: "55000" },
    "published policies must be immutable",
  );
  await assert.rejects(
    pool.query("insert into provider_webhook_events (provider, provider_event_id, event_type, payload_sha256, processing_status) values ('bachs', 'unverified-test-event', 'payment.succeeded', $1, 'processed')", ["c".repeat(64)]),
    { code: "23514" },
    "a webhook cannot be marked processed before signature verification",
  );
  const { rows: secondVariantRows } = await pool.query<{ id: string }>(
    "insert into product_variants (product_id, sku, size, color, price_kobo) values ($1, 'TEST-2', 'XL', 'Blue', 2500) returning id",
    [productRows[0]!.id],
  );
  await assert.rejects(
    pool.query("insert into order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot, size_snapshot, color_snapshot, unit_price_kobo, quantity, line_total_kobo) values ($1, $2, $3, 'Test product', 'TEST-2', 'XL', 'Blue', 2500, 2, 2500)", [orderRows[0]!.id, productRows[0]!.id, secondVariantRows[0]!.id]),
    { code: "23514" },
    "line totals must equal unit price times quantity",
  );
  await assert.rejects(
    pool.query("insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, order_currency) values ($1, 'invalid-provider-tuple', 'bachs', 'pending', 2500, 'NGN')", [orderRows[0]!.id]),
    { code: "23514" },
    "provider settlement metadata must be complete",
  );
  const previousDatabaseUrl=process.env.DATABASE_URL;
  process.env.DATABASE_URL=connectionString;
  await pool.query("insert into policy_drafts(id, content) values (1, 'Draft-only policy text')");
  const api=await createApiApplication(AppModule);
  try {
    await api.listen(0,"127.0.0.1");
    const address=api.getHttpServer().address() as AddressInfo;
    const base=`http://127.0.0.1:${address.port}`;
    const policyResponse = await fetch(`${base}/v1/policies/current`);
    assert.equal(policyResponse.status, 200, `active published policy is publicly readable without an admin session: ${await policyResponse.clone().text()}`);
    const policyPayload = await policyResponse.json() as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(policyPayload.data).sort(), ["content", "publishedAt", "version", "versionId"]);
    assert.equal(policyPayload.data.version, 1);
    assert.equal(policyPayload.data.versionId, policyId);
    assert.equal(policyPayload.data.content, approvedPolicyContent.replace(/\r\n/g, "\n"));
    assert.notEqual(policyPayload.data.content, "Draft-only policy text");
    await pool.query("delete from active_policy where id = 1");
    assert.equal((await fetch(`${base}/v1/policies/current`)).status, 404,
      "public policy retrieval fails safely before initial activation");
    await pool.query("insert into active_policy(id, policy_version_id) values (1, $1)", [policyId]);
    const categoriesResponse=await fetch(`${base}/v1/catalog/categories?limit=1`);
    assert.equal(categoriesResponse.status,200);
    const categoriesPayload=await categoriesResponse.json() as {data:Array<Record<string,unknown>>;meta:{nextCursor:string|null}};
    assert.equal(categoriesPayload.data.length,1);
    assert.deepEqual(Object.keys(categoriesPayload.data[0]!).sort(),["description","name","parentSlug","slug"]);
    const productsResponse=await fetch(`${base}/v1/catalog/products?q=Test&limit=10`);
    assert.equal(productsResponse.status,200);
    const productsPayload=await productsResponse.json() as {data:Array<Record<string,unknown>>;meta:{nextCursor:string|null}};
    assert.ok(productsPayload.data.some((product)=>product.slug==="test-product"));
    const detailResponse=await fetch(`${base}/v1/catalog/products/test-product`);
    assert.equal(detailResponse.status,200);
    const detailPayload=await detailResponse.json() as {data:Record<string,unknown>};
    assert.deepEqual(Object.keys(detailPayload.data).sort(),["category","description","images","name","slug","variants"]);
    const publicVariant=(detailPayload.data.variants as Array<Record<string,unknown>>)[0]!;
    assert.deepEqual(Object.keys(publicVariant).sort(),["availability","color","id","price","size"]);
    assert.deepEqual(Object.keys(publicVariant.price as Record<string,unknown>).sort(),["amountKobo","currency"]);
    assert.deepEqual(Object.keys(publicVariant.availability as Record<string,unknown>),["status"]);
    assert.equal((await fetch(`${base}/v1/admin/catalog/products`)).status,401);
  } finally {
    await api.close();
    if(previousDatabaseUrl===undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=previousDatabaseUrl;
  }
  const tokenClient = await pool.connect();
  try {
    await tokenClient.query("SET TIME ZONE 'America/New_York'");
    const { rows: tokenRows } = await tokenClient.query<{ id: string; issued_at: Date; expires_at: Date; lifetime_seconds: string }>(
      "insert into guest_order_tokens (order_id, token_hash, issued_at) values ($1, $2, '2026-03-01 12:00:00-05') returning id, issued_at, expires_at, extract(epoch from expires_at - issued_at)::text as lifetime_seconds",
      [orderRows[0]!.id, "b".repeat(64)],
    );
    assert.equal(Number(tokenRows[0]!.lifetime_seconds), 7_776_000, "guest tokens must expire after exactly 2,160 elapsed hours across DST");

    await tokenClient.query("SET TIME ZONE 'Asia/Tokyo'");
    await tokenClient.query("update guest_order_tokens set revoked_at = now() where id = $1", [tokenRows[0]!.id]);
    await assert.rejects(
      tokenClient.query("update guest_order_tokens set expires_at = issued_at + interval '89 days' where id = $1", [tokenRows[0]!.id]),
      { code: "23514" },
      "guest token expiry constraint must reject a shortened lifetime under another session timezone",
    );
  } finally {
    tokenClient.release();
  }

  await context.test("variant reservations are transaction-safe and lifecycle transitions are idempotent", async (t) => {
    const inventory = new InventoryReservationService(drizzle(pool, { schema: commerceSchema }));
    const makeFixture = async (slug: string, stock: number[]) => {
      const { rows: categories } = await pool.query<{ id: string }>(
        "insert into product_categories (slug, name) values ($1, $2) returning id",
        [`inventory-${slug}`, `Inventory ${slug}`],
      );
      const { rows: products } = await pool.query<{ id: string }>(
        "insert into products (category_id, slug, name, status, published_at) values ($1, $2, $3, 'published', now()) returning id",
        [categories[0]!.id, `inventory-${slug}`, `Inventory ${slug}`],
      );
      const variantIds: string[] = [];
      for (let index = 0; index < stock.length; index += 1) {
        const { rows: variants } = await pool.query<{ id: string }>(
          "insert into product_variants (product_id, sku, size, color, price_kobo) values ($1, $2, $3, 'Black', 2500) returning id",
          [products[0]!.id, `INV-${slug}-${index}`, `S${index}`],
        );
        variantIds.push(variants[0]!.id);
        await pool.query("insert into variant_stock (variant_id, on_hand, reserved) values ($1, $2, 0)", [variants[0]!.id, stock[index]]);
      }
      return { categoryId: categories[0]!.id, productId: products[0]!.id, variantIds };
    };
    const makeAttempt = async (status = "priced") => {
      const { rows } = await pool.query<{ id: string }>(
        "insert into checkout_attempts (idempotency_key, status, policy_version_id, product_total_kobo) values ($1, $2, $3, 2500) returning id",
        [`inventory-${randomUUID()}`, status, policyId],
      );
      return rows[0]!.id;
    };
    const makeOrder = async (checkoutAttemptId: string, orderStatus = "pending_payment", amountKobo = 2500) => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into orders (checkout_attempt_id, order_reference, order_status, customer_name, customer_email, customer_phone,
          delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at)
         values ($1, $2, $3, 'Test Customer', 'inventory@example.invalid', '+2348000000000', '{"city":"Lagos"}', $4, $5, 'test policy', now()) returning id`,
        [checkoutAttemptId, `INV-${randomUUID()}`, orderStatus, amountKobo, policyId],
      );
      return rows[0]!.id;
    };
    const makePaymentAttempt = async (orderId: string, status: string, initiated = true) => {
      const providerEvidenceId = randomUUID().replaceAll("-", "");
      const { rows } = await pool.query<{ id: string }>(
        `insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, provider_amount, provider_currency,
          provider_amount_unit, initiated_at, confirmed_at, provider_reference, provider_session_id, provider_amount_paid)
         values ($1, $2, 'bachs', $3, 2500, '25.00', 'NGN', 'major', case when $4 then now() else null end,
          case when $5 then now() else null end,case when $5 then $6 else null end,case when $5 then $7 else null end,
          case when $5 then '25.00' else null end) returning id`,
        [orderId, `inv-payment-${randomUUID()}`, status, initiated, status === "succeeded", `ch_test_${providerEvidenceId}`, `chk_test_${providerEvidenceId}`],
      );
      return rows[0]!.id;
    };
    const holdStockRows = async (variantIds: string[]): Promise<PoolClient> => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query("select variant_id from variant_stock where variant_id = any($1::uuid[]) order by variant_id for update", [variantIds]);
        return client;
      } catch (error) {
        client.release();
        throw error;
      }
    };
    const stockState = async (variantId: string) => {
      const { rows } = await pool.query<{ on_hand: number; reserved: number }>(
        "select on_hand, reserved from variant_stock where variant_id = $1", [variantId],
      );
      return rows[0]!;
    };
    const statusCode = (error: unknown) =>
      typeof error === "object" && error !== null && "getStatus" in error && typeof (error as { getStatus?: unknown }).getStatus === "function"
        ? (error as { getStatus(): number }).getStatus()
        : null;
    const assertConflict = async (promise: Promise<unknown>, message: string) => {
      await assert.rejects(promise, (error: unknown) => statusCode(error) === 409, message);
    };

    await t.test("overlapping checkouts competing for the last unit allocate exactly one reservation", async () => {
      const fixture = await makeFixture("last-unit", [1]);
      const attempts = await Promise.all([makeAttempt(), makeAttempt()]);
      const blocker = await holdStockRows(fixture.variantIds);
      const pending = attempts.map((checkoutAttemptId) => inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]));
      try {
        await waitForLockWaiters(pool, 2, "from variant_stock where variant_id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.allSettled(pending);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 1);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where variant_id=$1 and status='active'", [fixture.variantIds[0]!])).rows[0]!.count), 1);
      const winner = results.find((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof inventory.reserve>>> => result.status === "fulfilled")!;
      const winnerIndex = results.indexOf(winner);
      assert.equal((await inventory.reserve(attempts[winnerIndex]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }])).length, 1,
        "an exact cart retry returns the persisted reservation");
      await assertConflict(inventory.reserve(attempts[winnerIndex]!, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]),
        "a changed cart cannot reuse the checkout attempt");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
    });

    await t.test("concurrent exact replays for one checkout return the same reservation once", async () => {
      const fixture = await makeFixture("same-checkout-replay", [2]);
      const checkoutAttemptId = await makeAttempt();
      const blocker = await pool.connect();
      await blocker.query("begin");
      await blocker.query("select id from checkout_attempts where id=$1 for update", [checkoutAttemptId]);
      const pending = [0, 1].map(() => inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]));
      try {
        await waitForLockWaiters(pool, 2, "from checkout_attempts where id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const [first, second] = await Promise.all(pending);
      assert.equal(first[0]!.id, second[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 1);
    });

    await t.test("nonexistent and inactive catalogue rows cannot be reserved", async () => {
      const missingFixture = await makeFixture("missing-variant", [1]);
      const missingAttempt = await makeAttempt();
      await assertConflict(inventory.reserve(missingAttempt, [{ variantId: "00000000-0000-4000-8000-000000000099", quantity: 1 }]),
        "a nonexistent variant is not reservable");

      const inactiveVariant = await makeFixture("inactive-variant", [1]);
      await pool.query("update product_variants set is_active=false where id=$1", [inactiveVariant.variantIds[0]!]);
      await assertConflict(inventory.reserve(await makeAttempt(), [{ variantId: inactiveVariant.variantIds[0]!, quantity: 1 }]),
        "inactive variants are not reservable");

      const archivedProduct = await makeFixture("archived-product", [1]);
      await pool.query("update products set status='archived' where id=$1", [archivedProduct.productId]);
      await assertConflict(inventory.reserve(await makeAttempt(), [{ variantId: archivedProduct.variantIds[0]!, quantity: 1 }]),
        "variants of archived products are not reservable");

      const inactiveCategory = await makeFixture("inactive-category", [1]);
      await pool.query("update product_categories set is_active=false where id=$1", [inactiveCategory.categoryId]);
      await assertConflict(inventory.reserve(await makeAttempt(), [{ variantId: inactiveCategory.variantIds[0]!, quantity: 1 }]),
        "variants in inactive categories are not reservable");
      assert.deepEqual(await stockState(missingFixture.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual(await stockState(inactiveVariant.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual(await stockState(archivedProduct.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual(await stockState(inactiveCategory.variantIds[0]!), { on_hand: 1, reserved: 0 });
    });

    await t.test("a caller-owned transaction rolls back order, stock and audit together", async () => {
      const fixture = await makeFixture("composed-transaction", [2]);
      const checkoutAttemptId = await makeAttempt();
      const composedDatabase = drizzle(pool, { schema: commerceSchema });
      const createOrderAndReserve = async (abort: boolean) => composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, checkoutAttemptId);
        const { rows } = await tx.execute(sql`
          insert into orders (checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
            product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
          values (${checkoutAttemptId},${`INV-${randomUUID()}`},'Test Customer','composed@example.invalid','+2348000000000',
            '{"city":"Lagos"}',2500,${policyId},'test policy',now()) returning id`);
        const orderId = (rows[0] as { id: string }).id;
        const reservations = await inventory.reserveInTransaction(
          tx, checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }], orderId,
        );
        if (abort) throw new Error("rollback composed checkout");
        return reservations;
      });

      await assert.rejects(createOrderAndReserve(true), /rollback composed checkout/);
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 0 });

      const created = await createOrderAndReserve(false);
      assert.equal(created[0]!.orderId, (await pool.query("select id from orders where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 });
    });

    await t.test("caller-owned retries cannot attach new orders to terminal or failed checkout reservations", async () => {
      const fixture = await makeFixture("terminal-order-link", [3]);
      const expiredCheckout = await makeAttempt();
      const initial = await inventory.reserve(expiredCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [expiredCheckout]);
      await inventory.releaseAfterProviderExpiry(expiredCheckout, { confirmedAt: new Date(), paymentAttemptIds: [] });
      const lateOrderId = await makeOrder(expiredCheckout);
      const composedDatabase = drizzle(pool, { schema: commerceSchema });
      await assertConflict(composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, expiredCheckout);
        return inventory.reserveInTransaction(tx, expiredCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }], lateOrderId);
      }), "released reservations cannot be attached to a new order");
      assert.equal((await pool.query("select order_id,status from stock_reservations where id=$1", [initial[0]!.id])).rows[0]!.order_id, null);
      assert.equal((await inventory.reserve(expiredCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!.status, "released",
        "read-only exact retries may still return terminal reservation rows");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });

      const failedCheckout = await makeAttempt();
      await inventory.reserve(failedCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='failed' where id=$1", [failedCheckout]);
      const prematureOrderId = await makeOrder(failedCheckout);
      await assertConflict(composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, failedCheckout);
        return inventory.reserveInTransaction(tx, failedCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }], prematureOrderId);
      }), "a failed checkout cannot acquire an order link through an exact cart retry");
      assert.equal((await pool.query("select order_id,status from stock_reservations where checkout_attempt_id=$1", [failedCheckout])).rows[0]!.order_id, null);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 1 });
    });

    await t.test("many overlapping reservations never exceed available stock", async () => {
      const fixture = await makeFixture("many", [5]);
      const attempts = await Promise.all(Array.from({ length: 12 }, () => makeAttempt()));
      const blocker = await holdStockRows(fixture.variantIds);
      const pending = attempts.map((checkoutAttemptId) => inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]));
      try {
        await waitForLockWaiters(pool, 12, "from variant_stock where variant_id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.allSettled(pending);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 5);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 7);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 5, reserved: 5 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where variant_id=$1 and status='active'", [fixture.variantIds[0]!])).rows[0]!.count), 5);
    });

    await t.test("multi-variant reserve rolls back all stock when any line is unavailable", async () => {
      const fixture = await makeFixture("atomic", [4, 0]);
      const checkoutAttemptId = await makeAttempt();
      await assertConflict(inventory.reserve(checkoutAttemptId, [
        { variantId: fixture.variantIds[0]!, quantity: 2 },
        { variantId: fixture.variantIds[1]!, quantity: 1 },
      ]), "the unavailable second variant rejects the whole reservation");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 0 });
      assert.deepEqual(await stockState(fixture.variantIds[1]!), { on_hand: 0, reserved: 0 });
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 0,
        "a rolled-back reservation must not leave an audit row");
      await pool.query("update variant_stock set on_hand=1 where variant_id=$1", [fixture.variantIds[1]!]);
      const recovered = await inventory.reserve(checkoutAttemptId, [
        { variantId: fixture.variantIds[0]!, quantity: 2 },
        { variantId: fixture.variantIds[1]!, quantity: 1 },
      ]);
      assert.equal(recovered.length, 2, "a rolled-back all-or-nothing request can safely retry with the same checkout attempt");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 2 });
      assert.deepEqual(await stockState(fixture.variantIds[1]!), { on_hand: 1, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 1,
        "a successful retry writes one reserve transition audit");
    });

    await t.test("reversed cart ordering completes without deadlock and reserves both variants", async () => {
      const fixture = await makeFixture("reversed", [2, 2]);
      const attempts = await Promise.all([makeAttempt(), makeAttempt()]);
      const ordered = [...fixture.variantIds].sort();
      const blocker = await holdStockRows(ordered);
      const pending = [
        inventory.reserve(attempts[0]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }, { variantId: fixture.variantIds[1]!, quantity: 1 }]),
        inventory.reserve(attempts[1]!, [{ variantId: fixture.variantIds[1]!, quantity: 1 }, { variantId: fixture.variantIds[0]!, quantity: 1 }]),
      ];
      try {
        await waitForLockWaiters(pool, 2, "from variant_stock where variant_id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.all(pending);
      assert.equal(results[0]!.length, 2);
      assert.equal(results[1]!.length, 2);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 2 });
      assert.deepEqual(await stockState(fixture.variantIds[1]!), { on_hand: 2, reserved: 2 });
    });

    await t.test("reservation and owner stock adjustment serialize against the same variant", async () => {
      const fixture = await makeFixture("owner-race", [1]);
      const checkoutAttemptId = await makeAttempt();
      const blocker = await pool.connect();
      await blocker.query("begin");
      await blocker.query("select id from products where id=$1 for update", [fixture.productId]);
      const pending = [
        inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]),
        catalogue.adminVariantUpdate(fixture.variantIds[0]!, { onHand: 0 }),
      ];
      try {
        await waitForLockWaiters(pool, 2, "from products where id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const results = await Promise.allSettled(pending);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 1);
      const stock = await stockState(fixture.variantIds[0]!);
      assert.ok(stock.reserved <= stock.on_hand);
      assert.ok((stock.on_hand === 1 && stock.reserved === 1) || (stock.on_hand === 0 && stock.reserved === 0));
    });

    await t.test("expiry requires a due database expiry and complete closure evidence", async () => {
      const fixture = await makeFixture("expiry", [3]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]);
      await pool.query("update checkout_attempts set status='expired' where id=$1", [checkoutAttemptId]);
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: ["00000000-0000-4000-8000-000000000099"],
      }), "expiry evidence must cover the complete current payment-attempt set");
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        "expired status without a stored expiry timestamp cannot release reserved stock");
      await pool.query("update checkout_attempts set expires_at=clock_timestamp()+interval '1 minute' where id=$1", [checkoutAttemptId]);
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        "a future checkout expiry cannot release reserved stock");
      await pool.query("update checkout_attempts set expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);
      const released = await inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] });
      assert.equal(released[0]!.status, "released");
      assert.ok(released[0]!.providerExpiryConfirmedAt);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      await inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] });
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      assert.equal((await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]))[0]!.status, "released",
        "an exact terminal replay must not reopen released stock");
    });

    await t.test("a retryable PostgreSQL serialization error rolls back stock and retries the whole reservation", async () => {
      const fixture = await makeFixture("retryable-sqlstate", [2]);
      const checkoutAttemptId = await makeAttempt();
      const suffix = randomUUID().replaceAll("-", "");
      const sequenceName = `synthetic_retry_seq_${suffix}`;
      const functionName = `synthetic_retry_fn_${suffix}`;
      const triggerName = `synthetic_retry_trigger_${suffix}`;
      try {
        await pool.query(`create sequence ${sequenceName} start 1`);
        await pool.query(`create function ${functionName}() returns trigger language plpgsql as $$
          begin
            if nextval('${sequenceName}') = 1 then
              raise exception 'injected retryable serialization failure' using errcode = '40001';
            end if;
            return new;
          end
        $$`);
        await pool.query(`create trigger ${triggerName} before insert on stock_reservations
          for each row execute function ${functionName}()`);

        const reserved = await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
        assert.equal(reserved.length, 1);
        assert.equal(reserved[0]!.status, "active");
        assert.equal((await pool.query(`select last_value from ${sequenceName}`)).rows[0]!.last_value, "2",
          "the first trigger invocation must raise 40001 and force a whole-transaction retry");
        assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 },
          "the first attempt's stock update must roll back before the outer transaction retries");
        assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.count), 1);
        assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_reserved'", [checkoutAttemptId])).rows[0]!.count), 1);
      } finally {
        await pool.query(`drop trigger if exists ${triggerName} on stock_reservations`);
        await pool.query(`drop function if exists ${functionName}()`);
        await pool.query(`drop sequence if exists ${sequenceName}`);
      }
    });

    await t.test("concurrent provider-expiry workers release a due checkout once", async () => {
      const fixture = await makeFixture("expiry-workers", [2]);
      const checkoutAttemptId = await makeAttempt();
      const reservation = (await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);

      const blocker = await pool.connect();
      await blocker.query("begin");
      await blocker.query("select id from checkout_attempts where id=$1 for update", [checkoutAttemptId]);
      const pending = [
        inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [] }),
      ];
      try {
        await waitForLockWaiters(pool, 2, "from checkout_attempts where id");
      } finally {
        await blocker.query("commit");
        blocker.release();
      }
      const [first, second] = await Promise.all(pending);
      assert.equal(first[0]!.id, reservation.id);
      assert.equal(second[0]!.id, reservation.id);
      assert.equal(first[0]!.status, "released");
      assert.equal(second[0]!.status, "released");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 0 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_released'", [checkoutAttemptId])).rows[0]!.count), 1);
    });

    await t.test("a late successful payment cannot consume or reopen an already released reservation", async () => {
      const fixture = await makeFixture("late-payment-after-release", [1]);
      const checkoutAttemptId = await makeAttempt();
      const reservation = (await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "failed");
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);

      const released = await inventory.releaseAfterProviderExpiry(checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: [paymentAttemptId],
      });
      assert.equal(released[0]!.status, "released");
      await pool.query("update payment_attempts set status='succeeded',confirmed_at=clock_timestamp(),provider_reference='ch_late_inventory',provider_session_id='chk_late_inventory',provider_amount_paid='25.00' where id=$1", [paymentAttemptId]);

      await assertConflict(inventory.consume(paymentAttemptId), "a late success must not implicitly re-reserve released stock");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 0 });
      assert.deepEqual((await pool.query("select id,status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0],
        { id: reservation.id, status: "released" });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_consumed'", [checkoutAttemptId])).rows[0]!.count), 0);
    });

    await t.test("checkout failure releases only before provider initiation and preserves unrelated reservations", async () => {
      const fixture = await makeFixture("pre-provider-release", [3]);
      const attempts = await Promise.all([makeAttempt(), makeAttempt()]);
      await inventory.reserve(attempts[0]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      const unrelated = (await inventory.reserve(attempts[1]!, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='failed' where id=$1", [attempts[0]!]);
      const released = await inventory.releaseAfterCheckoutFailure(attempts[0]!);
      assert.equal(released[0]!.status, "released");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 1 });
      assert.deepEqual((await pool.query("select id,status,quantity from stock_reservations where id=$1", [unrelated.id])).rows[0],
        { id: unrelated.id, status: "active", quantity: 1 });
      await inventory.releaseAfterCheckoutFailure(attempts[0]!);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 1 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_released'", [attempts[0]!])).rows[0]!.count), 1,
        "idempotent release records only one state transition");

      const initiated = await makeAttempt();
      await inventory.reserve(initiated, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='failed' where id=$1", [initiated]);
      const orderId = await makeOrder(initiated);
      await makePaymentAttempt(orderId, "created", true);
      await assertConflict(inventory.releaseAfterCheckoutFailure(initiated), "an initiated provider attempt cannot use pre-provider release");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 2 });
    });

    await t.test("payment failure and cancellation require safe persisted terminal state", async () => {
      const fixture = await makeFixture("payment-failure", [4]);
      const failedCheckout = await makeAttempt();
      await inventory.reserve(failedCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [failedCheckout]);
      const failedOrder = await makeOrder(failedCheckout);
      const failedPayment = await makePaymentAttempt(failedOrder, "failed");
      await assertConflict(inventory.releaseAfterPaymentFailure(failedCheckout, { confirmedAt: new Date(), paymentAttemptIds: [] }),
        "closure evidence must cover every attempt");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 2 });
      await inventory.releaseAfterPaymentFailure(failedCheckout, { confirmedAt: new Date(), paymentAttemptIds: [failedPayment] });
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 0 });

      const heldCheckout = await makeAttempt();
      await inventory.reserve(heldCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [heldCheckout]);
      const heldOrder = await makeOrder(heldCheckout);
      const heldPayment = await makePaymentAttempt(heldOrder, "on_hold");
      await assertConflict(inventory.releaseAfterPaymentFailure(heldCheckout, { confirmedAt: new Date(), paymentAttemptIds: [heldPayment] }),
        "manual reconciliation holds must retain reserved stock");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 1 });

      const cancelledCheckout = await makeAttempt();
      await inventory.reserve(cancelledCheckout, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [cancelledCheckout]);
      await makeOrder(cancelledCheckout, "cancelled");
      await inventory.releaseAfterCancellation(cancelledCheckout);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 4, reserved: 1 });
    });

    await t.test("consumption requires a confirmed successful payment, decrements physical stock once, and cannot be released", async () => {
      const fixture = await makeFixture("consume", [5]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 2 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const { rows: orders } = await pool.query<{ id: string }>(
        `insert into orders (checkout_attempt_id, order_reference, order_status, customer_name, customer_email, customer_phone,
          delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at)
         values ($1, $2, 'paid', 'Test Customer', 'inventory@example.invalid', '+2348000000000', '{"city":"Lagos"}', 5000, $3, 'test policy', now()) returning id`,
        [checkoutAttemptId, `INV-${randomUUID()}`, policyId],
      );
      const { rows: payments } = await pool.query<{ id: string }>(
        `insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, provider_amount, provider_currency,
          provider_amount_unit, initiated_at)
         values ($1, $2, 'bachs', 'pending', 5000, '50.00', 'NGN', 'major', now()) returning id`,
        [orders[0]!.id, `inv-payment-${randomUUID()}`],
      );
      await assertConflict(inventory.consume(payments[0]!.id), "order status paid without verified payment evidence cannot consume stock");
      await assert.rejects(pool.query("update payment_attempts set status='succeeded', confirmed_at=now() where id=$1", [payments[0]!.id]),
        (error: unknown) => typeof error === "object" && error !== null && "code" in error && (error as { code: string }).code === "23514",
        "the database rejects successful attempts without Bachs evidence");
      await pool.query("update payment_attempts set status='succeeded',confirmed_at=now(),provider_reference='ch_inventory_confirmed',provider_session_id='chk_inventory_confirmed',provider_amount_paid='50.00' where id=$1", [payments[0]!.id]);
      const consumed = await inventory.consume(payments[0]!.id);
      assert.equal(consumed[0]!.status, "consumed");
      assert.equal(consumed[0]!.orderId, orders[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      await inventory.consume(payments[0]!.id);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 3, reserved: 0 });
      await assertConflict(inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [payments[0]!.id] }),
        "consumed stock cannot be released");
    });

    await t.test("consumption refuses to overwrite a reservation linked to another order", async () => {
      const fixture = await makeFixture("wrong-order-link", [2]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "succeeded");
      const otherCheckout = await makeAttempt();
      const otherOrderId = await makeOrder(otherCheckout);
      await pool.query("update stock_reservations set order_id=$2 where checkout_attempt_id=$1", [checkoutAttemptId, otherOrderId]);
      await assertConflict(inventory.consume(paymentAttemptId), "consumption cannot overwrite another order association");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 2, reserved: 1 });
      const row = (await pool.query("select order_id,status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!;
      assert.equal(row.order_id, otherOrderId);
      assert.equal(row.status, "active");
    });

    await t.test("caller-owned payment reconciliation and consumption commit or roll back together", async () => {
      const fixture = await makeFixture("composed-payment-consume", [1]);
      const checkoutAttemptId = await makeAttempt();
      const reservation = (await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]))[0]!;
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "pending");
      const composedDatabase = drizzle(pool, { schema: commerceSchema });
      const reconcileAndConsume = (abort: boolean) => composedDatabase.transaction(async (tx) => {
        await inventory.lockCheckoutAttemptForUpdate(tx, checkoutAttemptId);
        await tx.execute(sql`update payment_attempts set status='succeeded',confirmed_at=clock_timestamp(),provider_reference='ch_composed_confirmed',provider_session_id='chk_composed_confirmed',provider_amount_paid='25.00' where id=${paymentAttemptId}`);
        const consumed = await inventory.consumeInTransaction(tx, paymentAttemptId);
        if (abort) throw new Error("rollback composed payment transition");
        return consumed;
      });

      await assert.rejects(reconcileAndConsume(true), /rollback composed payment transition/);
      const afterRollback = (await pool.query("select status,confirmed_at from payment_attempts where id=$1", [paymentAttemptId])).rows[0]!;
      assert.equal(afterRollback.status, "pending");
      assert.equal(afterRollback.confirmed_at, null);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
      assert.deepEqual((await pool.query("select status,order_id from stock_reservations where id=$1", [reservation.id])).rows[0],
        { status: "active", order_id: null });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_consumed'", [checkoutAttemptId])).rows[0]!.count), 0);

      const consumed = await reconcileAndConsume(false);
      assert.equal(consumed[0]!.status, "consumed");
      assert.equal(consumed[0]!.orderId, orderId);
      assert.equal((await pool.query("select status from payment_attempts where id=$1", [paymentAttemptId])).rows[0]!.status, "succeeded");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 0, reserved: 0 });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action='inventory.reservations_consumed'", [checkoutAttemptId])).rows[0]!.count), 1);
    });

    await t.test("consume and expiry release serialize and a successful payment wins", async () => {
      const fixture = await makeFixture("consume-expiry-race", [1]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const { rows: orders } = await pool.query<{ id: string }>(
        `insert into orders (checkout_attempt_id, order_reference, order_status, customer_name, customer_email, customer_phone,
          delivery_address, product_total_kobo, accepted_policy_version_id, accepted_policy_content, policy_accepted_at)
         values ($1, $2, 'pending_payment', 'Test Customer', 'race@example.invalid', '+2348000000000', '{"city":"Lagos"}', 2500, $3, 'test policy', now()) returning id`,
        [checkoutAttemptId, `INV-${randomUUID()}`, policyId],
      );
      const { rows: payments } = await pool.query<{ id: string }>(
        `insert into payment_attempts (order_id, idempotency_key, provider, status, amount_kobo, provider_amount, provider_currency,
          provider_amount_unit, initiated_at, confirmed_at,provider_reference,provider_session_id,provider_amount_paid)
         values ($1, $2, 'bachs', 'succeeded', 2500, '25.00', 'NGN', 'major', now(), now(),'ch_expiry_race_consume','chk_expiry_race_consume','25.00') returning id`,
        [orders[0]!.id, `inv-race-payment-${randomUUID()}`],
      );
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);
      const results = await Promise.allSettled([
        inventory.consume(payments[0]!.id),
        inventory.releaseAfterProviderExpiry(checkoutAttemptId, { confirmedAt: new Date(), paymentAttemptIds: [payments[0]!.id] }),
      ]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected" && statusCode(result.reason) === 409).length, 1);
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 0, reserved: 0 });
      assert.equal((await pool.query("select status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.status, "consumed");
    });

    await t.test("expiry release waits for payment reconciliation and rejects its newly confirmed success", async () => {
      const fixture = await makeFixture("expiry-payment-lock-race", [1]);
      const checkoutAttemptId = await makeAttempt();
      await inventory.reserve(checkoutAttemptId, [{ variantId: fixture.variantIds[0]!, quantity: 1 }]);
      await pool.query("update checkout_attempts set status='ordered' where id=$1", [checkoutAttemptId]);
      const orderId = await makeOrder(checkoutAttemptId);
      const paymentAttemptId = await makePaymentAttempt(orderId, "pending");
      await pool.query("update checkout_attempts set status='expired',expires_at=clock_timestamp()-interval '1 second' where id=$1", [checkoutAttemptId]);

      const reconciliation = await pool.connect();
      await reconciliation.query("begin");
      await reconciliation.query("select id from checkout_attempts where id=$1 for update", [checkoutAttemptId]);
      await reconciliation.query("update payment_attempts set status='succeeded',confirmed_at=clock_timestamp(),provider_reference='ch_expiry_lock_race',provider_session_id='chk_expiry_lock_race',provider_amount_paid='25.00' where id=$1", [paymentAttemptId]);
      const pendingRelease = inventory.releaseAfterProviderExpiry(checkoutAttemptId, {
        confirmedAt: new Date(), paymentAttemptIds: [paymentAttemptId],
      });
      try {
        await waitForLockWaiters(pool, 1, "from checkout_attempts where id");
      } finally {
        await reconciliation.query("commit");
        reconciliation.release();
      }
      await assertConflict(pendingRelease, "expiry release must recheck the payment state after acquiring the checkout mutex");
      assert.deepEqual(await stockState(fixture.variantIds[0]!), { on_hand: 1, reserved: 1 });
      assert.equal((await pool.query("select status from payment_attempts where id=$1", [paymentAttemptId])).rows[0]!.status, "succeeded");
      assert.equal((await pool.query("select status from stock_reservations where checkout_attempt_id=$1", [checkoutAttemptId])).rows[0]!.status, "active");
    });

    await t.test("policy acceptance snapshots are validated and immutable", async () => {
      const makePolicyCheckout = async () => {
        const { rows } = await pool.query<{ id: string }>(
          "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'priced',$2,2500) returning id",
          [`policy-${randomUUID()}`, policyId],
        );
        return rows[0]!.id;
      };
      const insertOrder = async (tx: PolicyTransaction, checkoutId: string, snapshot: {
        versionId: string; content: string; acceptedAt: Date;
      }) => {
        await tx.execute(sql`
          insert into orders(checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
            product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
          values(${checkoutId},${`POL-${randomUUID()}`},'Policy Test','policy@example.invalid','+2348000000000',
            '{"city":"Lagos"}'::jsonb,2500,${snapshot.versionId},${snapshot.content},${snapshot.acceptedAt})
        `);
      };

      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: policyId, policyAccepted: false })),
        (error: unknown) => statusCode(error) === 422,
        "unchecked acceptance must be rejected",
      );
      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: undefined, policyAccepted: true })),
        (error: unknown) => statusCode(error) === 422,
        "missing policy version must be rejected",
      );
      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: "not-a-uuid", policyAccepted: true })),
        (error: unknown) => statusCode(error) === 422,
        "invalid policy version identifier must be rejected",
      );

      const rollbackCheckout = await makePolicyCheckout();
      await assert.rejects(db.transaction(async (tx) => {
        const snapshot = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: policyId,
          policyAccepted: true,
        });
        await insertOrder(tx, rollbackCheckout, snapshot);
        throw new Error("rollback accepted order");
      }), /rollback accepted order/);
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [rollbackCheckout])).rows[0]!.count), 0,
        "policy acceptance and order creation roll back together");

      const checkoutId = await makePolicyCheckout();
      const snapshot = await db.transaction(async (tx) => {
        const accepted = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: policyId,
          policyAccepted: true,
        });
        await insertOrder(tx, checkoutId, accepted);
        return accepted;
      });
      assert.equal(snapshot.versionId, policyId);
      assert.equal(snapshot.content, approvedPolicyContent.replace(/\r\n/g, "\n"));
      assert.ok(snapshot.acceptedAt instanceof Date);
      await assert.rejects(
        pool.query("update orders set accepted_policy_content = 'rewritten' where checkout_attempt_id = $1", [checkoutId]),
        { code: "55000" },
        "accepted policy text cannot be changed after order creation",
      );

      const secondPolicy = await db.transaction((tx) => policyService.publishVersionInTransaction(tx, policyBundleContent("Revised policy version 2"), adminId));
      assert.equal(secondPolicy.version, 2);
      const auditCountBeforeSeedReplay = Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.initial_%'")).rows[0]!.count);
      await assert.rejects(policyService.activateInitialPolicy(historicalPolicyContent), { status: 409 });
      assert.equal((await policyService.current()).versionId, secondPolicy.versionId,
        "the retired single-policy activator cannot re-point a later active policy");
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions where version_number = 1")).rows[0]!.count), 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.initial_%'")).rows[0]!.count), auditCountBeforeSeedReplay,
        "retired activation writes no provenance or activation audit events");
      const storedSnapshot = (await pool.query<{ accepted_policy_version_id: string; accepted_policy_content: string; policy_accepted_at: Date }>(
        "select accepted_policy_version_id,accepted_policy_content,policy_accepted_at from orders where checkout_attempt_id=$1",
        [checkoutId],
      )).rows[0]!;
      assert.equal(storedSnapshot.accepted_policy_version_id, policyId);
      assert.equal(storedSnapshot.accepted_policy_content, snapshot.content);
      assert.equal(storedSnapshot.policy_accepted_at.getTime(), snapshot.acceptedAt.getTime());
      await assert.rejects(
        db.transaction((tx) => policyService.validateCheckoutAcceptance(tx, { acceptedPolicyVersionId: policyId, policyAccepted: true })),
        (error: unknown) => statusCode(error) === 409 &&
          JSON.stringify((error as { getResponse(): unknown }).getResponse()).includes(secondPolicy.versionId),
        "stale acceptance is rejected with the current published version",
      );
      await pool.query("update orders set order_status = 'cancelled' where checkout_attempt_id = $1", [checkoutId]);
      await assert.rejects(
        pool.query("delete from orders where checkout_attempt_id = $1", [checkoutId]),
        { code: "55000" },
        "historical order policy snapshot cannot be deleted",
      );
      assert.equal(Number((await pool.query("select count(*)::int as count from active_policy")).rows[0]!.count), 1,
        "the active pointer remains a singleton");
    });

    await t.test("checkout and policy publication serialize across the order transaction", async () => {
      const makePolicyCheckout = async () => {
        const { rows } = await pool.query<{ id: string }>(
          "insert into checkout_attempts(idempotency_key,status,policy_version_id,product_total_kobo) values($1,'priced',$2,2500) returning id",
          [`policy-race-${randomUUID()}`, policyId],
        );
        return rows[0]!.id;
      };
      const insertPolicyOrder = async (tx: PolicyTransaction, checkoutId: string, snapshot: {
        versionId: string; content: string; acceptedAt: Date;
      }) => {
        await tx.execute(sql`
          insert into orders(checkout_attempt_id,order_reference,customer_name,customer_email,customer_phone,delivery_address,
            product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
          values(${checkoutId},${`POL-${randomUUID()}`},'Policy Race','policy-race@example.invalid','+2348000000000',
            '{"city":"Lagos"}'::jsonb,2500,${snapshot.versionId},${snapshot.content},${snapshot.acceptedAt})
        `);
      };
      const current = await policyService.current();
      assert.equal(current.version, 2);

      const checkoutId = await makePolicyCheckout();
      let markCheckoutReady!: () => void;
      let allowCheckoutCommit!: () => void;
      const checkoutReady = new Promise<void>((resolveReady) => { markCheckoutReady = resolveReady; });
      const checkoutMayCommit = new Promise<void>((resolveCommit) => { allowCheckoutCommit = resolveCommit; });
      const checkoutFirst = db.transaction(async (tx) => {
        const accepted = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: current.versionId,
          policyAccepted: true,
        });
        await insertPolicyOrder(tx, checkoutId, accepted);
        markCheckoutReady();
        await checkoutMayCommit;
        return accepted;
      });
      await checkoutReady;
      let markFirstPublicationReady!: () => void;
      let allowFirstPublicationCommit!: () => void;
      const publicationReady = new Promise<void>((resolveReady) => { markFirstPublicationReady = resolveReady; });
      const publicationMayCommit = new Promise<void>((resolveCommit) => { allowFirstPublicationCommit = resolveCommit; });
      const publisherWaiting = db.transaction(async (tx) => {
        const published = await policyService.publishVersionInTransaction(tx, policyBundleContent("Revised policy version 3"), adminId);
        markFirstPublicationReady();
        await publicationMayCommit;
        return published;
      });
      try {
        await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for update");
        assert.equal((await policyService.current()).versionId, current.versionId,
          "the publisher cannot change the pointer while an accepting checkout holds FOR SHARE");
      } finally {
        allowCheckoutCommit();
      }
      const checkoutSnapshot = await checkoutFirst;
      await publicationReady;
      allowFirstPublicationCommit();
      const checkoutFirstPublication = await publisherWaiting;
      assert.equal(checkoutSnapshot.versionId, current.versionId);
      assert.equal(checkoutFirstPublication.version, 3);
      assert.equal((await pool.query("select accepted_policy_version_id from orders where checkout_attempt_id=$1", [checkoutId])).rows[0]!.accepted_policy_version_id,
        current.versionId, "checkout that locked first commits its accepted version before publication");

      const beforePublishFirst = await policyService.current();
      const publisherReady = new Promise<void>((resolveReady) => { markFirstPublicationReady = resolveReady; });
      const publisherCanCommit = new Promise<void>((resolveCommit) => { allowFirstPublicationCommit = resolveCommit; });
      const publisherFirst = db.transaction(async (tx) => {
        const published = await policyService.publishVersionInTransaction(tx, policyBundleContent("Revised policy version 4"), adminId);
        markFirstPublicationReady();
        await publisherCanCommit;
        return published;
      });
      await publisherReady;
      const staleCheckoutId = await makePolicyCheckout();
      const staleCheckout = db.transaction(async (tx) => {
        const accepted = await policyService.validateCheckoutAcceptance(tx, {
          acceptedPolicyVersionId: beforePublishFirst.versionId,
          policyAccepted: true,
        });
        await insertPolicyOrder(tx, staleCheckoutId, accepted);
      });
      try {
        await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for share");
      } finally {
        allowFirstPublicationCommit();
      }
      const fourthPolicy = await publisherFirst;
      await assert.rejects(staleCheckout, (error: unknown) => statusCode(error) === 409 &&
        JSON.stringify((error as { getResponse(): unknown }).getResponse()).includes(fourthPolicy.versionId),
      "checkout waiting behind publication must reject its stale version");
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [staleCheckoutId])).rows[0]!.count), 0,
        "stale checkout cannot persist an order");

      await assert.rejects(db.transaction(async (tx) => {
        await policyService.publishVersionInTransaction(tx, policyBundleContent("Rolled back policy version"), adminId);
        throw new Error("rollback policy publication");
      }), /rollback policy publication/);
      assert.equal((await policyService.current()).versionId, fourthPolicy.versionId,
        "failed publication rolls back the active pointer");
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count), 4,
        "failed publication leaves no phantom history row");
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count), 6,
        "publication and activation audit history is append-only and complete");
    });

    await t.test("guest checkout snapshots, tokens, idempotency, and recovery remain transactional", async (t) => {
      const database = drizzle(pool, { schema: commerceSchema });
      const currentPolicy = await policyService.current();
      const fixtureSlug = `guest-${randomUUID().slice(0, 8)}`;
      const fixture = await makeFixture(fixtureSlug, [5, 2]);
      const auth = {
        authorize: async () => ({ actorAdminId: adminId, verificationId: randomUUID() }),
      };
      const commerce = new CommerceService(database, inventory, policyService, auth, customerAuth);
      await t.test("checkout rate limits share hashed client counters in PostgreSQL", async () => {
        const address = "203.0.113.195";
        for (let count = 1; count <= 10; count += 1) {
          const result = await commerce.consumeCheckoutRateLimit(address);
          assert.equal(result.allowed, true);
        }
        const limited = await commerce.consumeCheckoutRateLimit(address);
        assert.equal(limited.allowed, false);
        assert.ok(limited.retryAfterSeconds >= 1 && limited.retryAfterSeconds <= 60);
        const stored = (await pool.query<{ clientKeyHash: string; requestCount: number }>(
          "select client_key_hash as \"clientKeyHash\",request_count as \"requestCount\" from checkout_rate_limits where client_key_hash=$1",
          [createHash("sha256").update(address).digest("hex")])).rows[0]!;
        assert.equal(stored.requestCount, 11);
        assert.notEqual(stored.clientKeyHash, address, "rate-limit storage must not persist the raw client IP");
      });
      const customer = {
        name: "Guest Checkout Test",
        email: `guest-${randomUUID()}@example.invalid`,
        phone: "+2348000000000",
        deliveryAddress: { line1: "10 Sample Road", city: "Lagos", state: "NG-LA", country: "NG" },
      };
      const items = [
        { variantId: fixture.variantIds[0]!, quantity: 1 },
        { variantId: fixture.variantIds[1]!, quantity: 2 },
      ];
      const payload = { items, customer, acceptedPolicyVersionId: currentPolicy.versionId, policyAccepted: true };

      const checkoutBearer = randomToken();
      const checkoutCsrf = randomToken();
      const checkoutIdentity = (await pool.query<{ id: string }>(
        "insert into customer_identities(canonical_email,verified_at) values($1,clock_timestamp()) returning id", [customer.email],
      )).rows[0]!.id;
      await pool.query(
        `insert into customer_sessions(identity_id,token_hash,csrf_token_hash,idle_expires_at,absolute_expires_at,metadata_delete_after)
         values($1,$2,$3,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '24 hours',clock_timestamp()+interval '30 days')`,
        [checkoutIdentity, createHash("sha256").update(checkoutBearer).digest("hex"), createHash("sha256").update(checkoutCsrf).digest("hex")],
      );
      const checkoutTransport = { headers: { origin: "http://localhost:3000", "x-customer-bff-key-id": "current", "x-customer-bff-key": customerKeys.bff } };
      const rollbackStockBefore = (await pool.query<{ variant_id: string; reserved: number; on_hand: number }>(
        "select variant_id,reserved,on_hand from variant_stock where variant_id=any($1::uuid[]) order by variant_id", [items.map((line) => line.variantId)],
      )).rows;
      for (const failure of ["grant-insert", "grant-audit"] as const) {
        const suffix = `${failure}-${randomUUID()}`;
        const key = `cod499:${suffix}`;
        const triggerName = `auray_test_reject_cod499_${failure.replaceAll("-", "_")}`;
        const functionName = `${triggerName}_fn`;
        if (failure === "grant-insert") {
          await pool.query(`create function ${functionName}() returns trigger language plpgsql as $$
            begin if new.grant_source='verified_checkout' then raise exception 'injected checkout grant persistence failure'; end if; return new; end $$`);
          await pool.query(`create trigger ${triggerName} before insert on customer_order_access for each row execute function ${functionName}()`);
        } else {
          await pool.query(`create function ${functionName}() returns trigger language plpgsql as $$
            begin if new.action='customer_order_access.granted' then raise exception 'injected checkout grant audit failure'; end if; return new; end $$`);
          await pool.query(`create trigger ${triggerName} before insert on audit_events for each row execute function ${functionName}()`);
        }
        try {
          const injectedFailure = `injected checkout ${failure === "grant-insert" ? "grant persistence" : "grant audit"} failure`;
          await assert.rejects(commerce.checkout(key, payload, checkoutBearer, checkoutTransport), (error: unknown) => {
            const cause = (error as { cause?: { message?: string } })?.cause;
            return typeof cause?.message === "string" && cause.message.includes(injectedFailure);
          });
        } finally {
          if (failure === "grant-insert") await pool.query(`drop trigger ${triggerName} on customer_order_access`);
          else await pool.query(`drop trigger ${triggerName} on audit_events`);
          await pool.query(`drop function ${functionName}()`);
        }
        assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [key])).rows[0]!.count), 0,
          `${failure} failure rolls back the checkout attempt`);
        assert.equal(Number((await pool.query("select count(*)::int as count from orders o join checkout_attempts c on c.id=o.checkout_attempt_id where c.idempotency_key=$1", [key])).rows[0]!.count), 0,
          `${failure} failure rolls back the order and dependent records`);
        assert.deepEqual((await pool.query<{ variant_id: string; reserved: number; on_hand: number }>(
          "select variant_id,reserved,on_hand from variant_stock where variant_id=any($1::uuid[]) order by variant_id", [items.map((line) => line.variantId)],
        )).rows, rollbackStockBefore, `${failure} failure leaves checkout stock unchanged`);
      }

      const preview = await commerce.preview(items);
      assert.deepEqual((preview as { productTotal: unknown }).productTotal, { amountKobo: 7500, currency: "NGN" });
      assert.equal((preview as { deliveryChargeExcluded: boolean }).deliveryChargeExcluded, true);
      await assert.rejects(commerce.preview([{ variantId: fixture.variantIds[1]!, quantity: 3 }]), (error: unknown) => statusCode(error) === 409,
        "preview rejects an unavailable requested quantity without reserving stock");
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [fixture.variantIds[1]])).rows[0]!.reserved), 0);

      const invalidKeys = ["invalid-guest", "invalid-whatsapp", "invalid-note", "missing-acceptance", "false-acceptance", "invalid-policy", "stale-policy"]
        .map((prefix) => `${prefix}-${randomUUID()}`);
      const nulOrderNoteKey = `invalid-note-nul-${randomUUID()}`;
      const unicodeOrderNoteKey = `invalid-note-unicode-${randomUUID()}`;
      await assert.rejects(commerce.checkout(invalidKeys[0]!, { ...payload, customer: { ...customer, email: "not-an-email" } }),
        (error: unknown) => statusCode(error) === 400, "invalid guest contact data is rejected");
      await assert.rejects(commerce.checkout(invalidKeys[1]!, { ...payload, customer: { ...customer, whatsapp: "+0123456789" } }),
        (error: unknown) => statusCode(error) === 400, "invalid WhatsApp numbers are rejected");
      await assert.rejects(commerce.checkout(invalidKeys[2]!, { ...payload, customer: { ...customer, orderNote: "x".repeat(501) } }),
        (error: unknown) => statusCode(error) === 400, "order notes over 500 characters are rejected");
      await assert.rejects(commerce.checkout(nulOrderNoteKey, { ...payload, customer: { ...customer, orderNote: "call\u0000me" } }),
        (error: unknown) => statusCode(error) === 400, "NUL order notes are rejected before PostgreSQL insertion");
      await assert.rejects(commerce.checkout(unicodeOrderNoteKey, { ...payload, customer: { ...customer, orderNote: "😀".repeat(501) } }),
        (error: unknown) => statusCode(error) === 400, "order-note length is capped by Unicode code points");
      await assert.rejects(commerce.checkout(invalidKeys[3]!, { ...payload, policyAccepted: undefined }),
        (error: unknown) => statusCode(error) === 422, "missing affirmative policy acceptance is rejected");
      await assert.rejects(commerce.checkout(invalidKeys[4]!, { ...payload, policyAccepted: false }),
        (error: unknown) => statusCode(error) === 422, "false policy acceptance is rejected");
      await assert.rejects(commerce.checkout(invalidKeys[5]!, { ...payload, acceptedPolicyVersionId: "not-a-uuid" }),
        (error: unknown) => statusCode(error) === 422, "malformed policy version IDs are rejected");
      await assert.rejects(commerce.checkout(invalidKeys[6]!, { ...payload, acceptedPolicyVersionId: randomUUID() }),
        (error: unknown) => statusCode(error) === 409, "stale policy versions are rejected");
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=any($1::varchar[])", [[...invalidKeys, nulOrderNoteKey, unicodeOrderNoteKey]])).rows[0]!.count), 0,
        "invalid guest or policy inputs leave no durable idempotency claim");

      const missingVariantKey = `missing-variant-${randomUUID()}`;
      await assert.rejects(commerce.checkout(missingVariantKey, { ...payload, items: [{ variantId: randomUUID(), quantity: 1 }] }),
        (error: unknown) => statusCode(error) === 409, "missing variants fail closed as availability changes");
      const unpublishedFixture = await makeFixture(`guest-unpublished-${randomUUID().slice(0, 8)}`, [2]);
      await pool.query("update products set status='draft' where id=$1", [unpublishedFixture.productId]);
      const unpublishedKey = `unpublished-product-${randomUUID()}`;
      await assert.rejects(commerce.checkout(unpublishedKey, { ...payload, items: [{ variantId: unpublishedFixture.variantIds[0]!, quantity: 1 }] }),
        (error: unknown) => statusCode(error) === 409, "unpublished products cannot be ordered");
      const unavailableCheckoutKey = `out-of-stock-${randomUUID()}`;
      await assert.rejects(commerce.checkout(unavailableCheckoutKey, { ...payload, items: [{ variantId: fixture.variantIds[1]!, quantity: 3 }] }),
        (error: unknown) => statusCode(error) === 409, "order creation rechecks stock after a preview");
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=any($1::varchar[])", [[missingVariantKey, unpublishedKey, unavailableCheckoutKey]])).rows[0]!.count), 0,
        "unavailable variants and products roll back their idempotency claims");

      const idempotencyKey = `guest-success-${randomUUID()}`;
      const contactPayload = { ...payload, customer: { ...customer, deliveryAddress: { ...customer.deliveryAddress, state: "NG-LA" }, whatsapp: "00 234 (803) 123-4567", orderNote: "  Please call first  " } };
      const created = await commerce.checkout(idempotencyKey, contactPayload);
      assert.equal(created.replay, false);
      if (created.replay) assert.fail("first successful checkout must return its token once");
      const orderReference = String(created.data.orderReference);
      const rawToken = String(created.data.guestAccessToken);
      const rawPaymentToken = String(created.data.paymentInitiationToken);
      assert.equal(created.data.orderStatus, "pending_payment");
      assert.deepEqual(created.data.productPayment, { status: "created" });
      assert.equal(Object.hasOwn(created.data, "checkoutUrl"), false, "Order creation does not start provider checkout");
      assert.match(rawToken, /^[A-Za-z0-9_-]{43}$/);
      assert.match(rawPaymentToken, /^[A-Za-z0-9_-]{43}$/);

      const persisted = (await pool.query<{
        id: string; checkoutAttemptId: string; total: string; acceptedPolicyContent: string; acceptedPolicyAt: Date; whatsapp: string | null; orderNote: string | null; deliveryAddress: { state: string; country: string };
      }>(`select o.id,o.checkout_attempt_id as "checkoutAttemptId",o.product_total_kobo::text as total,
                 o.accepted_policy_content as "acceptedPolicyContent",o.policy_accepted_at as "acceptedPolicyAt",
                 o.customer_whatsapp as whatsapp,o.customer_order_note as "orderNote",o.delivery_address as "deliveryAddress"
          from orders o where o.order_reference=$1`, [orderReference])).rows[0]!;
      assert.equal(persisted.total, "7500");
      const checkoutCustomer = (await pool.query<{ id:string; customerId:string; sourceOrderId:string }>(
        `select o.id,o.customer_id as "customerId",c.source_order_id as "sourceOrderId"
           from orders o join customers c on c.id=o.customer_id where o.id=$1`, [persisted.id])).rows[0]!;
      assert.equal(checkoutCustomer.customerId.length, 36, "new checkouts associate an internal customer within order creation");
      assert.equal(checkoutCustomer.sourceOrderId, persisted.id, "the creating order is retained as unique customer provenance");
      assert.equal(persisted.acceptedPolicyContent, currentPolicy.content);
      assert.ok(persisted.acceptedPolicyAt instanceof Date);
      assert.equal(persisted.whatsapp, "+2348031234567", "checkout normalizes WhatsApp into E.164 inside the transaction");
      assert.equal(persisted.deliveryAddress.state, "Lagos", "checkout snapshots store canonical subdivision names");
      assert.equal(persisted.deliveryAddress.country, "NG", "checkout snapshots preserve country codes");
      await pool.query("update orders set customer_whatsapp=$2 where id=$1", [persisted.id, "+6903101"]);
      assert.equal((await pool.query("select customer_whatsapp from orders where id=$1", [persisted.id])).rows[0]?.customer_whatsapp, "+6903101",
        "the migrated PostgreSQL constraint permits the shared parser's valid seven-digit E.164 result");
      await pool.query("update orders set customer_whatsapp=$2 where id=$1", [persisted.id, "+2348031234567"]);
      assert.equal(persisted.orderNote, "Please call first", "checkout trims and persists the optional plain-text note");
      const storedToken = (await pool.query<{ tokenHash: string; lifetime: string }>(
        `select token_hash as "tokenHash",extract(epoch from expires_at-issued_at)::text as lifetime
         from guest_order_tokens where order_id=$1`, [persisted.id])).rows[0]!;
      assert.equal(storedToken.tokenHash, createHash("sha256").update(rawToken).digest("hex"));
      assert.notEqual(storedToken.tokenHash, rawToken);
      assert.equal(storedToken.lifetime, "7776000.000000");
      const storedPaymentToken = (await pool.query<{ tokenHash: string; lifetime: string; attemptMatches: boolean }>(
        `select pit.token_hash as "tokenHash",extract(epoch from pit.expires_at-pit.issued_at)::text as lifetime,
                pit.payment_attempt_id=(select id from payment_attempts where order_id=$1) as "attemptMatches"
         from payment_initiation_tokens pit join payment_attempts pa on pa.id=pit.payment_attempt_id
         where pa.order_id=$1`, [persisted.id])).rows[0]!;
      assert.equal(storedPaymentToken.tokenHash, createHash("sha256").update(rawPaymentToken).digest("hex"));
      assert.notEqual(storedPaymentToken.tokenHash, rawPaymentToken);
      assert.equal(storedPaymentToken.lifetime, "86400.000000");
      assert.equal(storedPaymentToken.attemptMatches, true);
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [fixture.variantIds[1]])).rows[0]!.reserved), 0);
      assert.deepEqual((await pool.query("select status from payment_attempts where order_id=$1", [persisted.id])).rows[0], { status: "created" });
      assert.equal(Number((await pool.query("select count(*)::int as count from payment_events where payment_attempt_id in (select id from payment_attempts where order_id=$1)", [persisted.id])).rows[0]!.count), 1);
      const orderNotification = (await pool.query<{ idempotencyKey: string; eventType: string; recipient: string; payload: { orderId?: string; orderReference?: string; orderStatus?: string; fulfilmentStatus?: string; productTotalKobo?: string } }>(
        `select idempotency_key as "idempotencyKey",event_type as "eventType",recipient,payload
         from email_outbox where idempotency_key=$1`, [`cod409:order-created:${persisted.id}`])).rows[0]!;
      assert.equal(orderNotification.eventType, "guest_order.created");
      assert.equal(orderNotification.recipient, customer.email);
      assert.deepEqual(orderNotification.payload, { orderId: persisted.id, orderReference, orderStatus: "pending_payment", fulfilmentStatus: "unfulfilled", productTotalKobo: "7500" });
      assert.equal(JSON.stringify(orderNotification.payload).includes(rawToken), false,
        "transactional notification does not persist the guest bearer token");
      assert.equal(Number((await pool.query("select count(*)::int as count from email_outbox where idempotency_key=$1", [`cod477:owner-order-paid:${persisted.id}`])).rows[0]!.count), 0,
        "order creation does not enqueue an owner paid-order notification");

      const receipt = await commerce.guestOrder(orderReference, rawToken);
      assert.equal((receipt as { orderStatus: string }).orderStatus, "pending_payment");
      assert.equal(Object.hasOwn(receipt, "customerEmail"), false);
      assert.equal(Object.hasOwn(receipt, "deliveryAddress"), false);
      assert.equal(((receipt as { items: Array<{ productName: string }> }).items)[0]!.productName.startsWith("Inventory guest-"), true);
      const guestFulfilment = new FulfilmentService(pool);
      await guestFulfilment.recordDeliveryPayment(orderReference, { status: "paid" }, adminId);
      assert.deepEqual((await commerce.guestOrder(orderReference, rawToken) as { deliveryPayment: unknown }).deliveryPayment, { status: "paid" },
        "the private guest projection exposes an unlinked record before any quote history");
      const firstGuestQuote = await guestFulfilment.createQuote(orderReference, { amountKobo: 1200 }, adminId);
      assert.equal((await commerce.guestOrder(orderReference, rawToken) as { deliveryPayment: unknown }).deliveryPayment, null,
        "a pre-quote unlinked event does not carry into a new quote in the guest projection");
      await guestFulfilment.updateQuote(orderReference, firstGuestQuote.id, "accepted", adminId);
      await guestFulfilment.recordDeliveryPayment(orderReference, { quoteId: firstGuestQuote.id, status: "unpaid" }, adminId);
      await guestFulfilment.recordDeliveryPayment(orderReference, { quoteId: firstGuestQuote.id, status: "paid" }, adminId);
      assert.deepEqual((await commerce.guestOrder(orderReference, rawToken) as { deliveryPayment: unknown }).deliveryPayment, { status: "paid" },
        "the private guest projection reflects the active accepted quote's own event");
      const replacementGuestQuote = await guestFulfilment.createQuote(orderReference, { amountKobo: 1300 }, adminId);
      assert.equal((await commerce.guestOrder(orderReference, rawToken) as { deliveryPayment: unknown }).deliveryPayment, null,
        "the guest projection does not transfer a paid event to a replacement quote");
      await guestFulfilment.updateQuote(orderReference, replacementGuestQuote.id, "accepted", adminId);
      await guestFulfilment.recordDeliveryPayment(orderReference, { quoteId: replacementGuestQuote.id, status: "unpaid" }, adminId);
      assert.deepEqual((await commerce.guestOrder(orderReference, rawToken) as { deliveryPayment: unknown }).deliveryPayment, { status: "unpaid" },
        "the guest projection reads the replacement quote's new status");
      await assert.rejects(commerce.guestOrder(orderReference, "A".repeat(43)), (error: unknown) => statusCode(error) === 404);
      await assert.rejects(commerce.guestOrder(`${orderReference}-wrong`, rawToken), (error: unknown) => statusCode(error) === 404);

      const replay = await commerce.checkout(idempotencyKey, { ...payload, customer: { ...customer, name: "Changed valid body" } });
      assert.deepEqual(replay, { replay: true, orderReference });
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id=$1", [persisted.checkoutAttemptId])).rows[0]!.count), 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from customers where source_order_id=$1", [persisted.id])).rows[0]!.count), 1,
        "an idempotent checkout replay does not create a second customer profile");
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id=$1", [persisted.checkoutAttemptId])).rows[0]!.count), 0);

      await t.test("parallel matching checkouts share one profile while conflicts and corrections remain separate", async (t) => {
        const firstFixture = await makeFixture(`customer-match-a-${randomUUID().slice(0, 8)}`, [3]);
        const secondFixture = await makeFixture(`customer-match-b-${randomUUID().slice(0, 8)}`, [3]);
        const sharedEmail = `customer-match-${randomUUID()}@example.invalid`;
        const firstIdentity = { name: "  Straße   Guest ", email: sharedEmail, phone: "+1 (202) 555-0100", whatsapp: "+12025550111", deliveryAddress: customer.deliveryAddress };
        const secondIdentity = { name: "STRASSE GUEST", email: sharedEmail.toUpperCase(), phone: "+12025550100", whatsapp: "+12025550112", deliveryAddress: customer.deliveryAddress };
        const [firstCreated, secondCreated] = await Promise.all([
          commerce.checkout(`customer-match-a-${randomUUID()}`, { ...payload, items: [{ variantId: firstFixture.variantIds[0]!, quantity: 1 }], customer: firstIdentity }),
          commerce.checkout(`customer-match-b-${randomUUID()}`, { ...payload, items: [{ variantId: secondFixture.variantIds[0]!, quantity: 1 }], customer: secondIdentity }),
        ]);
        assert.equal(firstCreated.replay || secondCreated.replay, false);
        if (firstCreated.replay || secondCreated.replay) assert.fail("distinct matching checkouts must create distinct orders");
        const matchedOrders = await pool.query<{ id:string; customerId:string; name:string; email:string; phone:string }>(
          `select id,customer_id as "customerId",customer_name as name,customer_email as email,customer_phone as phone
             from orders where order_reference=any($1::varchar[]) order by id`,
          [[String(firstCreated.data.orderReference), String(secondCreated.data.orderReference)]],
        );
        assert.equal(matchedOrders.rows.length, 2);
        assert.equal(matchedOrders.rows[0]!.customerId, matchedOrders.rows[1]!.customerId, "concurrent equivalent contacts resolve to one unambiguous profile");
        assert.deepEqual(new Set(matchedOrders.rows.map((row) => row.name)), new Set([firstIdentity.name, secondIdentity.name]), "original order contact snapshots remain distinct");
        const matchingProfileId = matchedOrders.rows[0]!.customerId;

        const conflictFixture = await makeFixture(`customer-match-c-${randomUUID().slice(0, 8)}`, [2]);
        const overlapFixture = await makeFixture(`customer-match-d-${randomUUID().slice(0, 8)}`, [2]);
        const conflictEmail = `customer-conflict-${randomUUID()}@example.invalid`;
        const overlapEmail = `customer-overlap-${randomUUID()}@example.invalid`;
        const [conflictOne, conflictTwo, conflictThree] = await Promise.all([
          commerce.checkout(`customer-conflict-a-${randomUUID()}`, { ...payload, items: [{ variantId: firstFixture.variantIds[0]!, quantity: 1 }], customer: { ...firstIdentity, email: conflictEmail, phone: "+12025550120" } }),
          commerce.checkout(`customer-conflict-b-${randomUUID()}`, { ...payload, items: [{ variantId: conflictFixture.variantIds[0]!, quantity: 1 }], customer: { ...firstIdentity, email: conflictEmail, phone: "+442070313000" } }),
          commerce.checkout(`customer-conflict-c-${randomUUID()}`, { ...payload, items: [{ variantId: overlapFixture.variantIds[0]!, quantity: 1 }], customer: { ...firstIdentity, email: overlapEmail, phone: "+12025550120" } }),
        ]);
        if (conflictOne.replay || conflictTwo.replay || conflictThree.replay) assert.fail("overlapping conflict fixtures must create orders");
        const conflicted = await pool.query<{ customerId:string }>(
          "select customer_id as \"customerId\" from orders where order_reference=any($1::varchar[])",
          [[String(conflictOne.data.orderReference), String(conflictTwo.data.orderReference), String(conflictThree.data.orderReference)]],
        );
        assert.equal(new Set(conflicted.rows.map((row) => row.customerId)).size, 3,
          "concurrent overlaps on email and phone create separate profiles without a false exact match");

        const customers = new CustomersService(pool);
        const priorReadsFlag = process.env.CUSTOMERS_READS_ENABLED;
        delete process.env.CUSTOMERS_READS_ENABLED;
        await assert.rejects(customers.list({ page: 1, pageSize: 25 }), (error: unknown) => statusCode(error) === 503,
          "customer reads remain disabled before reconciliation");
        await assert.rejects(customers.correctionTargets({ page: 1, pageSize: 25 }), (error: unknown) => statusCode(error) === 503,
          "correction-target reads also respect the customer reconciliation gate");
        const current = matchedOrders.rows[0]!;
        const target = conflicted.rows[0]!.customerId;
        const preEnableCorrection = await customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: matchingProfileId, targetCustomerId: target, reasonCode: "OPERATOR_REVIEW", actorAdminId: adminId });
        assert.equal(preEnableCorrection.customerId, target, "owner corrections remain available for reconciliation while customer reads are disabled");
        const integrationActor: McpWriteActor = {
          kind: "mcp-integration", integrationId: randomUUID(), clientId: "https://customer-correction.example.test/mcp",
          requestId: `test_${randomUUID()}`, scopes: ["customers:correct"], operationIdentity: "b".repeat(64),
          trustedOwnerApproval: { approvalId: randomUUID(), actionId: randomUUID(), ownerAdminId: adminId,
            approvedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), operationIdentity: "b".repeat(64) },
          transactionEntryHook: async (transaction) => {
            assert.equal(transaction.kind, "postgres");
            await transaction.handle.query("select pg_advisory_xact_lock($1,$2)", [119301, 494]);
          },
          transactionHook: async (transaction, result) => {
            assert.equal(transaction.kind, "postgres");
            await transaction.handle.query(
              `insert into audit_events(actor_admin_id,action,entity_type,entity_id,details)
               select null,'mcp.test.action_result','order',id,$2::jsonb from orders where order_reference=$1`,
              [String(firstCreated.data.orderReference), JSON.stringify(result)],
            );
          },
        };
        const mcpCorrection = await customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: target, targetCustomerId: matchingProfileId, reasonCode: "CUSTOMER_REQUEST", mcpActor: integrationActor });
        assert.equal(mcpCorrection.customerId, matchingProfileId);
        const atomicAudit = await pool.query<{ count: string }>(
          "select count(*)::text as count from audit_events where action='mcp.test.action_result' and entity_id=(select id::text from orders where order_reference=$1)",
          [String(firstCreated.data.orderReference)],
        );
        assert.equal(atomicAudit.rows[0]?.count, "1", "integration action result hook commits with the association mutation");
        await assert.rejects(customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: matchingProfileId, targetCustomerId: target, reasonCode: "CUSTOMER_REQUEST", mcpActor: {
          ...integrationActor, transactionHook: async () => { throw new Error("injected action result persistence failure"); },
        } }), /injected action result persistence failure/);
        const rolledBackAssociation = await pool.query<{ customerId: string }>("select customer_id as \"customerId\" from orders where order_reference=$1", [String(firstCreated.data.orderReference)]);
        assert.equal(rolledBackAssociation.rows[0]?.customerId, matchingProfileId, "action result failure rolls back the customer association mutation");
        process.env.CUSTOMERS_READS_ENABLED = "true";
        t.after(() => { if (priorReadsFlag === undefined) delete process.env.CUSTOMERS_READS_ENABLED; else process.env.CUSTOMERS_READS_ENABLED = priorReadsFlag; });
        const list = await customers.list({ page: 1, pageSize: 25, q: sharedEmail });
        const summary = list.data.find((row) => row.id === matchingProfileId);
        assert.ok(summary);
        assert.equal(summary?.orderCount, 2);
        assert.equal(summary?.paidOrderCount, 0, "unpaid orders never count as purchases");
        assert.equal(summary?.returningCustomer, false);
        assert.equal(summary?.netProductSpendKobo, "0");
        const detail = await customers.detail(matchingProfileId, 1, 10);
        assert.equal(detail.orders.length, 2);
        assert.deepEqual(new Set(detail.orders.map((row) => row.customerWhatsapp)), new Set([firstIdentity.whatsapp, secondIdentity.whatsapp]),
          "history retains each matched order's own WhatsApp snapshot");

        const profileWhatsApp = (await pool.query<{whatsapp:string|null}>("select whatsapp_number as whatsapp from customers where id=$1", [matchingProfileId])).rows[0]!.whatsapp;
        const laterFixture = await makeFixture(`customer-match-later-${randomUUID().slice(0, 8)}`, [2]);
        const laterCheckout = await commerce.checkout(`customer-match-later-${randomUUID()}`, { ...payload, items: [{ variantId: laterFixture.variantIds[0]!, quantity: 1 }], customer: { ...secondIdentity, whatsapp: "+12025550113" } });
        assert.equal(laterCheckout.replay, false);
        const laterDetail = await customers.detail(matchingProfileId, 1, 10);
        assert.equal(laterDetail.orders.length, 3);
        assert.ok(laterDetail.orders.some((row) => row.customerWhatsapp === "+12025550113"), "a later order's different WhatsApp remains available in history");
        assert.equal((await pool.query<{whatsapp:string|null}>("select whatsapp_number as whatsapp from customers where id=$1", [matchingProfileId])).rows[0]!.whatsapp,
          profileWhatsApp, "later order contact values never overwrite the profile creation snapshot");

        const corrected = await customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: matchingProfileId, targetCustomerId: target, reasonCode: "INCORRECT_ASSOCIATION", actorAdminId: adminId });
        assert.equal(corrected.previousCustomerId, matchingProfileId);
        await assert.rejects(customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: matchingProfileId, targetCustomerId: matchingProfileId, reasonCode: "INCORRECT_ASSOCIATION", actorAdminId: adminId }),
          (error: unknown) => statusCode(error) === 409, "expected-current association prevents a stale correction");
        const snapshots = await pool.query<{ name:string; email:string; phone:string; customerId:string }>(
          "select customer_name as name,customer_email as email,customer_phone as phone,customer_id as \"customerId\" from orders where id=$1", [current.id]);
        assert.equal(snapshots.rows[0]!.name, current.name);
        assert.equal(snapshots.rows[0]!.email, current.email);
        assert.equal(snapshots.rows[0]!.phone, current.phone);
        const separate = await customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: target, createSeparateProfile: true, reasonCode: "OPERATOR_REVIEW", actorAdminId: adminId });
        assert.notEqual(separate.customerId, target);
        assert.equal((await pool.query("select source_order_id from customers where id=$1", [separate.customerId])).rows[0]!.source_order_id, null,
          "a correction-created separate profile has no source-order provenance");
        const correctedOrderId = (await pool.query<{id:string}>("select id from orders where order_reference=$1", [String(firstCreated.data.orderReference)])).rows[0]!.id;
        assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='customer.association_corrected' and entity_id=$1", [correctedOrderId])).rows[0]!.count), 3,
          "association corrections are audited without contact values");
        assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='mcp.customer.association_corrected' and entity_id=$1", [correctedOrderId])).rows[0]!.count), 1,
          "MCP correction audit remains separately attributable");

        await customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: separate.customerId, targetCustomerId: matchingProfileId, reasonCode: "OPERATOR_REVIEW", actorAdminId: adminId });
        const orderlessLookup = await customers.correctionTargets({ page: 1, pageSize: 25, q: sharedEmail, excludeCustomerId: matchingProfileId });
        const orderlessTarget = orderlessLookup.data.find((row) => row.id === separate.customerId);
        assert.ok(orderlessTarget, "profiles with no associated orders remain correction targets");
        assert.equal(orderlessLookup.total, 1, "the current profile is excluded before target pagination totals are calculated");
        assert.deepEqual(Object.keys(orderlessTarget!).sort(), ["displayName", "email", "id", "phone", "whatsappNumber"].sort(),
          "correction target responses include only the identity and contact data required by the picker");
        assert.equal("netProductSpendKobo" in orderlessTarget!, false);
        const reassociated = await customers.correctAssociation({ orderReference: String(firstCreated.data.orderReference), expectedCustomerId: matchingProfileId, targetCustomerId: separate.customerId, reasonCode: "OPERATOR_REVIEW", actorAdminId: adminId });
        assert.equal(reassociated.customerId, separate.customerId, "an existing orderless profile can receive an order again through the audited correction flow");
        const targetPageOne = await customers.correctionTargets({ page: 1, pageSize: 1, q: "customer", excludeCustomerId: matchingProfileId });
        const targetPageTwo = await customers.correctionTargets({ page: 2, pageSize: 1, q: "customer", excludeCustomerId: matchingProfileId });
        assert.ok(targetPageOne.total > 1, "synthetic profiles exercise multiple correction-target pages");
        assert.equal(targetPageOne.data.length, 1);
        assert.equal(targetPageTwo.data.length, 1);
        assert.notEqual(targetPageOne.data[0]!.id, targetPageTwo.data[0]!.id, "stable pagination returns distinct correction targets");

        const lockFixture = await makeFixture(`customer-lock-${randomUUID().slice(0, 8)}`, [3]);
        const lockIdentity = { name: "Customer Lock Guest", email: `customer-lock-${randomUUID()}@example.invalid`, phone: "+12025550190", deliveryAddress: customer.deliveryAddress };
        const lockSeed = await commerce.checkout(`customer-lock-seed-${randomUUID()}`, { ...payload, items: [{ variantId: lockFixture.variantIds[0]!, quantity: 1 }], customer: lockIdentity });
        if (lockSeed.replay) assert.fail("lock fixture checkout must be new");
        const lockSeedOrder = (await pool.query<{id:string;customerId:string}>("select id,customer_id as \"customerId\" from orders where order_reference=$1", [String(lockSeed.data.orderReference)])).rows[0]!;
        let lockRaceTimer: ReturnType<typeof setTimeout> | undefined;
        const lockRace = Promise.all([
          commerce.checkout(`customer-lock-live-${randomUUID()}`, { ...payload, items: [{ variantId: lockFixture.variantIds[0]!, quantity: 1 }], customer: lockIdentity }),
          customers.correctAssociation({ orderReference: String(lockSeed.data.orderReference), expectedCustomerId: lockSeedOrder.customerId,
            targetCustomerId: lockSeedOrder.customerId, reasonCode: "OPERATOR_REVIEW", actorAdminId: adminId }),
        ]);
        const lockRaceTimeout = new Promise<never>((_, reject) => { lockRaceTimer = setTimeout(() => reject(new Error("checkout and customer correction lock acquisition timed out")), 5_000); });
        const [lockLiveCheckout] = await Promise.race([lockRace, lockRaceTimeout]).finally(() => { if (lockRaceTimer) clearTimeout(lockRaceTimer); });
        assert.equal(lockLiveCheckout.replay, false);
        const lockRaceOrders = await pool.query<{customerId:string}>(
          "select customer_id as \"customerId\" from orders where order_reference=any($1::varchar[])",
          [[String(lockSeed.data.orderReference), String(lockLiveCheckout.data.orderReference)]],
        );
        assert.equal(new Set(lockRaceOrders.rows.map((row) => row.customerId)).size, 1,
          "checkout and correction serialize on the same contacts and retain one correct profile");

        const financialFixture = await makeFixture(`customer-financial-${randomUUID().slice(0, 8)}`, [12]);
        const financialIdentity = { name:"Financial Evidence Guest",email:`financial-${randomUUID()}@example.invalid`,phone:"+12025550333",deliveryAddress:customer.deliveryAddress };
        const financeOrders = new Map<string,{reference:string;id:string;paymentId:string;chargeId:string}>();
        const makeFinancialOrder = async (key:string, options: { reconciliation?: "valid" | "missing" | "mismatched"; confirmedAt?: string; separateCustomer?: boolean } = {}) => {
          const customerIdentity = options.separateCustomer ? {
            ...financialIdentity,
            email:`financial-${randomUUID()}@example.invalid`,
            phone:`+1202${randomUUID().replaceAll("-", "").slice(0, 7)}`,
          } : financialIdentity;
          const created = await commerce.checkout(`customer-financial-${key}-${randomUUID()}`, { ...payload, items:[{variantId:financialFixture.variantIds[0]!,quantity:1}],customer:customerIdentity });
          if (created.replay) assert.fail("financial fixture order must be new");
          const reference = String(created.data.orderReference);
          const order = (await pool.query<{id:string}>("select id from orders where order_reference=$1", [reference])).rows[0]!;
          const attempt = (await pool.query<{id:string}>("select id from payment_attempts where order_id=$1", [order.id])).rows[0]!;
          const chargeId = `finance-charge-${randomUUID()}`; const sessionId = `finance-session-${randomUUID()}`;
          await pool.query(
            `update payment_attempts set provider='bachs',status='succeeded',amount_kobo=2500,order_currency='NGN',provider_amount='25.00',
               provider_amount_paid='25.00',provider_currency='NGN',provider_amount_unit='decimal_major',provider_fee_amount='0.00',
               provider_fee_currency='NGN',provider_fee_paid_by='merchant',provider_merchant_bears_cost=true,provider_payment_method='card',
               provider_is_refundable=true,provider_reference=$2,provider_session_id=$3,confirmed_at=$4::timestamptz where id=$1`,
            [attempt.id,chargeId,sessionId,options.confirmedAt ?? new Date().toISOString()]);
          await pool.query("update orders set order_status='paid' where id=$1", [order.id]);
          if (options.reconciliation !== "missing") {
            const details = {checkoutId:sessionId,chargeId,baseAmount:options.reconciliation === "mismatched" ? "24.99" : "25.00",amountPaid:"25.00",feeAmount:"0.00",feeCurrency:"NGN",currency:"NGN",confirmedBy:"test reconciliation"};
            await pool.query(
              `insert into payment_events(payment_attempt_id,event_type,previous_status,next_status,details)
               values($1,'provider_reconciled_success','created','succeeded',$2::jsonb)`, [attempt.id,JSON.stringify(details)]);
          }
          const item = { reference,id:order.id,paymentId:attempt.id,chargeId };
          financeOrders.set(key,item); return item;
        };
        const addRefund = async (
          key:string, amountKobo:number, refundedAmount:string,
          options: { requestStatus?: "succeeded"|"pending"|"ambiguous"|"failed"; attemptStatus?: "succeeded"|"failed"|"ambiguous"; evidence?: "valid"|"missing"|"mismatched"|"duplicate"; confirmedAt?: string; capture?:{paymentId:string;chargeId:string} } = {},
        ) => {
          const order = financeOrders.get(key)!; const requestId = randomUUID(); const targetCapture = options.capture ?? order;
          await pool.query(
            `insert into refund_requests(id,payment_attempt_id,idempotency_key,amount_kobo,currency,status,requested_by)
             values($1,$2,$3,$4,'NGN',$5,$6)`,
            [requestId,targetCapture.paymentId,`finance-refund-${randomUUID()}`,amountKobo,options.requestStatus ?? "succeeded",adminId]);
          if ((options.requestStatus ?? "succeeded") !== "succeeded") return;
          const attemptId = randomUUID(); const refundReference = `finance-ref-${randomUUID()}`; const providerRefundId = `finance-refund-id-${randomUUID()}`;
          const requestedAmount = `${Math.floor(amountKobo/100)}.${String(amountKobo%100).padStart(2,"0")}`;
          await pool.query(
            `insert into refund_attempts(id,refund_request_id,provider,provider_reference,provider_refund_id,provider_charge_id,
               requested_amount,refunded_amount,status,provider_amount,provider_currency,confirmed_at)
             values($1,$2,'bachs',$3,$4,$5,$6,$7,$8,$6,'NGN',$9::timestamptz)`,
            [attemptId,requestId,refundReference,providerRefundId,targetCapture.chargeId,requestedAmount,refundedAmount,
              options.attemptStatus ?? "succeeded",(options.attemptStatus ?? "succeeded") === "succeeded" ? options.confirmedAt ?? new Date().toISOString() : null]);
          if ((options.attemptStatus ?? "succeeded") !== "succeeded" || options.evidence === "missing") return;
          const eventDetails = {
            providerRefundId,chargeId:targetCapture.chargeId,reference:refundReference,requestedAmount,
            refundedAmount:options.evidence === "mismatched" ? "0.01" : refundedAmount,currency:"NGN",
          };
          await pool.query(
            `insert into refund_events(refund_request_id,refund_attempt_id,event_type,status,details)
             values($1,$2,'provider.refund_succeeded','succeeded',$3::jsonb)`,
            [requestId,attemptId,JSON.stringify(eventDetails)]);
          if (options.evidence === "duplicate") {
            await pool.query(
              `insert into refund_events(refund_request_id,refund_attempt_id,event_type,status,details)
               values($1,$2,'provider.refund_succeeded','succeeded',$3::jsonb)`, [requestId,attemptId,JSON.stringify(eventDetails)]);
          }
        };
        await makeFinancialOrder("paid", {confirmedAt:"2026-11-15T00:00:00.000Z"});
        await makeFinancialOrder("partial", {confirmedAt:"2026-11-16T00:00:00.000Z"}); await addRefund("partial",1000,"9.00",{confirmedAt:"2026-11-20T00:00:00.000Z"});
        await makeFinancialOrder("full", {confirmedAt:"2026-11-17T00:00:00.000Z"}); await addRefund("full",2500,"25.00",{confirmedAt:"2026-11-21T00:00:00.000Z"});
        await makeFinancialOrder("pending-refund"); await addRefund("pending-refund",500,"0.00",{requestStatus:"pending"});
        const disputed = await makeFinancialOrder("disputed");
        await pool.query("update payment_attempts set status='disputed' where id=$1", [disputed.paymentId]);
        await pool.query("update orders set order_status='on_hold' where id=$1", [disputed.id]);
        await pool.query("insert into payment_events(payment_attempt_id,event_type,previous_status,next_status,details) values($1,'provider.dispute_opened','succeeded','disputed','{}')", [disputed.paymentId]);
        await addRefund("disputed",500,"5.00");
        const underpaid = await makeFinancialOrder("underpaid");
        await pool.query("update payment_attempts set status='underpaid',provider_amount_paid='10.00' where id=$1", [underpaid.paymentId]);
        await pool.query("update orders set order_status='pending_payment' where id=$1", [underpaid.id]);
        await pool.query("insert into payment_events(payment_attempt_id,event_type,previous_status,next_status,details) values($1,'provider_underpaid','succeeded','underpaid','{}')", [underpaid.paymentId]);
        const onHold = await makeFinancialOrder("on-hold");
        await pool.query("update payment_attempts set status='on_hold' where id=$1", [onHold.paymentId]);
        await pool.query("update orders set order_status='on_hold' where id=$1", [onHold.id]);
        await pool.query("insert into payment_events(payment_attempt_id,event_type,previous_status,next_status,details) values($1,'manual_review_required','succeeded','on_hold','{}')", [onHold.paymentId]);
        const inexact = await makeFinancialOrder("inexact");
        await pool.query("update payment_attempts set provider_amount_paid='24.99' where id=$1", [inexact.paymentId]);
        const mixed = await makeFinancialOrder("mixed");
        const excludedCapture = (await pool.query<{id:string;chargeId:string;sessionId:string}>(
          `insert into payment_attempts(order_id,idempotency_key,provider,status,amount_kobo,order_currency,provider_amount,provider_amount_paid,
             provider_currency,provider_amount_unit,provider_reference,provider_session_id,confirmed_at)
           values($1,$2,'bachs','disputed',2500,'NGN','25.00','25.00','NGN','decimal_major',$3,$4,now()) returning id,provider_reference as "chargeId",provider_session_id as "sessionId"`,
          [mixed.id,`finance-mixed-dispute-${randomUUID()}`,`finance-mixed-charge-${randomUUID()}`,`finance-mixed-session-${randomUUID()}`])).rows[0]!;
        await pool.query(
          "insert into payment_events(payment_attempt_id,event_type,previous_status,next_status,details) values($1,'provider.dispute_opened','created','disputed','{}')",
          [excludedCapture.id]);
        await addRefund("mixed",500,"5.00",{capture:{paymentId:excludedCapture.id,chargeId:excludedCapture.chargeId}});

        await makeFinancialOrder("duplicate-reconciliation", {separateCustomer:true});
        const duplicateCapture=financeOrders.get("duplicate-reconciliation")!;
        const reconciliationDetails={checkoutId:(await pool.query<{sessionId:string}>("select provider_session_id as \"sessionId\" from payment_attempts where id=$1",[duplicateCapture.paymentId])).rows[0]!.sessionId,
          chargeId:duplicateCapture.chargeId,baseAmount:"25.00",amountPaid:"25.00",feeAmount:"0.00",feeCurrency:"NGN",currency:"NGN",confirmedBy:"duplicate reconciliation fixture"};
        await pool.query(
          `insert into payment_events(payment_attempt_id,event_type,previous_status,next_status,details)
           values($1,'provider_reconciled_success','created','succeeded',$2::jsonb)`,[duplicateCapture.paymentId,JSON.stringify(reconciliationDetails)]);
        await makeFinancialOrder("missing-reconciliation",{reconciliation:"missing",separateCustomer:true});
        await makeFinancialOrder("mismatched-reconciliation",{reconciliation:"mismatched",separateCustomer:true});
        await makeFinancialOrder("failed-refund",{separateCustomer:true}); await addRefund("failed-refund",500,"0.00",{requestStatus:"failed"});
        await makeFinancialOrder("ambiguous-refund",{separateCustomer:true}); await addRefund("ambiguous-refund",500,"0.00",{requestStatus:"ambiguous"});
        await makeFinancialOrder("failed-refund-attempt",{separateCustomer:true}); await addRefund("failed-refund-attempt",500,"0.00",{attemptStatus:"failed"});
        await makeFinancialOrder("missing-refund-evidence",{separateCustomer:true}); await addRefund("missing-refund-evidence",500,"5.00",{evidence:"missing"});
        await makeFinancialOrder("mismatched-refund-evidence",{separateCustomer:true}); await addRefund("mismatched-refund-evidence",500,"5.00",{evidence:"mismatched"});
        await makeFinancialOrder("duplicate-refund-evidence",{separateCustomer:true}); await addRefund("duplicate-refund-evidence",1000,"9.00",{evidence:"duplicate"});

        const factOrderIds=[...financeOrders.values()].map((order)=>order.id);
        const financialFacts=await pool.query<FinancialFactRow>(
          `select * from (${financialFactsSql}) facts where facts."orderId"=any($1::uuid[]) order by facts."factType",facts."orderId",facts."refundAttemptId"`,
          [factOrderIds],
        );
        const captureFacts=financialFacts.rows.filter((fact)=>fact.factType==="capture");
        const refundFacts=financialFacts.rows.filter((fact)=>fact.factType==="confirmed_refund");
        assert.equal(captureFacts.length,11,"each eligible payment attempt emits exactly one capture fact, including when reconciliation evidence is duplicated");
        assert.equal(refundFacts.length,3,"only evidence-backed successful refund attempts emit refund facts, once each");
        assert.equal(captureFacts.some((fact)=>fact.orderId===financeOrders.get("missing-reconciliation")!.id),false,"a missing reconciliation event excludes the capture");
        assert.equal(captureFacts.some((fact)=>fact.orderId===financeOrders.get("mismatched-reconciliation")!.id),false,"mismatched reconciliation details exclude the capture");
        assert.equal(refundFacts.some((fact)=>fact.orderId===financeOrders.get("missing-refund-evidence")!.id),false,"a successful refund attempt without event evidence is excluded");
        assert.equal(refundFacts.some((fact)=>fact.orderId===financeOrders.get("mismatched-refund-evidence")!.id),false,"mismatched refund event details are excluded");
        const paidCaptureFact=captureFacts.find((fact)=>fact.orderId===financeOrders.get("paid")!.id)!;
        assert.equal(paidCaptureFact.capturedPrincipalKobo,"2500");
        assert.equal(paidCaptureFact.capturedAt?.toISOString(),"2026-11-15T00:00:00.000Z");
        const fullRefundFact=refundFacts.find((fact)=>fact.orderId===financeOrders.get("full")!.id)!;
        assert.equal(fullRefundFact.refundedAmountKobo,"2500");
        assert.equal(fullRefundFact.refundConfirmedAt?.toISOString(),"2026-11-21T00:00:00.000Z");

        const captureDay=parseReportingPeriod({from:"2026-11-15",to:"2026-11-15"},new Date("2026-11-16T12:00:00.000Z"));
        const refundDay=parseReportingPeriod({from:"2026-11-20",to:"2026-11-21"},new Date("2026-11-22T12:00:00.000Z"));
        const financialAnalytics=new FinancialAnalyticsService(pool);
        const analyticsCapture=await financialAnalytics.getOverview(captureDay);
        assert.deepEqual(analyticsCapture.current,{grossSalesKobo:"2500",confirmedRefundsKobo:"0",netRevenueKobo:"2500",paidOrders:1},"capture confirmation is attributed independently from future refunds");
        const analyticsRefund=await financialAnalytics.getOverview(refundDay);
        assert.deepEqual(analyticsRefund.current,{grossSalesKobo:"0",confirmedRefundsKobo:"3400",netRevenueKobo:"-3400",paidOrders:0},"confirmed refunds for fully and partially refunded purchases land in their own interval");
        const trendRange=parseReportingPeriod({from:"2026-11-15",to:"2026-11-21"},new Date("2026-11-22T12:00:00.000Z"));
        const analyticsTrend=await financialAnalytics.getTrends(trendRange,"day");
        assert.equal(analyticsTrend.length,7);
        assert.deepEqual(analyticsTrend.map((bucket)=>[bucket.label,bucket.grossSalesKobo,bucket.confirmedRefundsKobo,bucket.paidOrders]),[
          ["2026-11-15","2500","0",1],["2026-11-16","2500","0",1],["2026-11-17","2500","0",1],
          ["2026-11-18","0","0",0],["2026-11-19","0","0",0],["2026-11-20","0","900",0],["2026-11-21","0","2500",0],
        ],"trends retain the capture date, refund dates, and empty zero-filled buckets");
        const financeQueryPlan=await pool.query<{"QUERY PLAN":string}>(
          `explain (format text) with facts as (${financialFactsSql}), selected_facts as (
             select * from facts f where (f."factType"='capture' and ((f."capturedAt">=$1 and f."capturedAt"<$2) or (f."capturedAt">=$3 and f."capturedAt"<$4))) or
               (f."factType"='confirmed_refund' and ((f."refundConfirmedAt">=$1 and f."refundConfirmedAt"<$2) or (f."refundConfirmedAt">=$3 and f."refundConfirmedAt"<$4)))
           ) select coalesce(sum(f."capturedPrincipalKobo"::numeric) filter(where f."factType"='capture' and f."capturedAt">=$1 and f."capturedAt"<$2),0)
             from selected_facts f`,
          [captureDay.from,captureDay.to,captureDay.comparison.from,captureDay.comparison.to]);
        assert.ok(financeQueryPlan.rows.some((row)=>/Aggregate/.test(row["QUERY PLAN"])),"synthetic PostgreSQL plan should show an aggregate over eligible financial facts");

        const financialCustomerId = (await pool.query<{id:string}>("select customer_id as id from orders where id=$1", [financeOrders.get("paid")!.id])).rows[0]!.id;
        const financialDetail = await customers.detail(financialCustomerId,1,50);
        assert.equal(financialDetail.paidOrderCount,4,"existing customer paid-order classification is unchanged by evidence fixture additions");
        assert.equal(financialDetail.returningCustomer,true,"returning means two or more eligible paid orders, regardless of later refunds");
        assert.equal(financialDetail.netProductSpendKobo,"6600","existing customer lifetime net spend remains 6,600 kobo after the shared facts extraction");
        const orderProjection = new AdminOrdersService(pool);
        const customerStates = new Map(financialDetail.orders.map((row) => [String(row.orderReference), { payment:String(row.productPaymentStatus),order:String(row.orderStatus) }]));
        const expectedFinanceStates = new Map([
          ["paid","paid"],["partial","partially_refunded"],["full","refunded"],["pending-refund","refund_pending"],
          ["disputed","disputed"],["underpaid","underpaid"],["on-hold","on_hold"],["inexact","paid"],
          ["mixed","disputed"],
        ]);
        for (const [key,expectedPayment] of expectedFinanceStates) {
          const order = financeOrders.get(key)!;
          const orderState = await orderProjection.get(order.reference) as {productPaymentStatus:string;orderStatus:string};
          const customerState = customerStates.get(order.reference);
          assert.ok(customerState);
          assert.equal(customerState?.payment,orderState.productPaymentStatus,`${key} payment state matches the Orders API`);
          assert.equal(customerState?.order,orderState.orderStatus,`${key} order state matches the Orders API`);
          assert.equal(orderState.productPaymentStatus,expectedPayment,`${key} uses its expected authoritative state`);
        }

        const backfillEnv = { DATABASE_URL: connectionString, AURAY_TEST_DATABASE_URL: connectionString };
        const legacyIds = ["00000000-0000-4000-8000-000000000010", "00000000-0000-4000-8000-000000000020"];
        const legacyEmail = `legacy-${randomUUID()}@example.invalid`;
        const legacyContact = { name: "Legacy Backfill Guest", email: legacyEmail, phone: "+2348031234568", whatsapp: "+2348031234569" };
        const legacyAddress = { line1: "10 Synthetic Road", city: "Lagos", state: "Lagos", country: "NG" };
        const legacySnapshots: Array<{id:string;name:string;email:string;phone:string;address:Record<string,unknown>}> = [];
        for (const id of legacyIds) {
          const checkoutAttemptId = randomUUID();
          const idempotencyKey = `legacy-backfill-${randomUUID()}`;
          await pool.query("insert into checkout_attempts(id,idempotency_key,status,policy_version_id,product_total_kobo) values($1,$2,'ordered',$3,2500)",
            [checkoutAttemptId, idempotencyKey, currentPolicy.versionId]);
          await pool.query(
            `insert into orders(id,checkout_attempt_id,order_reference,order_status,fulfilment_status,customer_name,customer_email,
                 customer_phone,customer_whatsapp,delivery_address,product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
             values($1,$2,$3,'pending_payment','unfulfilled',$4,$5,$6,$7,$8::jsonb,2500,$9,$10,now())`,
            [id, checkoutAttemptId, `AUR-LEGACY-${randomUUID().slice(0, 8).toUpperCase()}`, legacyContact.name, legacyContact.email,
              legacyContact.phone, legacyContact.whatsapp, JSON.stringify(legacyAddress), currentPolicy.versionId, currentPolicy.content]);
          legacySnapshots.push({ id, name: legacyContact.name, email: legacyContact.email, phone: legacyContact.phone, address: legacyAddress });
        }
        const backfillArgs = ["--limit=1", "--batches=2"];
        const dryRun = runApiScript("maintenance/backfill-customers.ts", backfillEnv, 15_000, ["--dry-run", ...backfillArgs]);
        assert.equal(dryRun.status, 0, "the isolated backfill dry run succeeds");
        assert.equal(dryRun.stdout.includes(legacyEmail), false, "backfill reports never expose raw contact values");
        const dryRunReport = JSON.parse(dryRun.stdout.trim()) as { mode:string; processed:number; batches:number; counts:Record<string,number> };
        assert.equal(dryRunReport.mode, "dry-run-simulation");
        assert.equal(dryRunReport.processed, 2);
        assert.equal(dryRunReport.batches, 2);
        assert.equal(dryRunReport.counts.no_match, 1);
        assert.equal(dryRunReport.counts.exact_single_match, 1, "the simulated customer persists across batch boundaries");
        assert.equal(Number((await pool.query("select count(*)::int as count from orders where id=any($1::uuid[]) and customer_id is not null", [legacyIds])).rows[0]!.count), 0,
          "a dry run does not persist profiles or associations");
        const applied = runApiScript("maintenance/backfill-customers.ts", backfillEnv, 15_000, backfillArgs);
        assert.equal(applied.status, 0, "the isolated two-batch backfill applies");
        const afterBackfill = await pool.query<{customerId:string;sourceOrderId:string;name:string;email:string;phone:string;address:Record<string,unknown>}>(
          `select o.customer_id as "customerId",c.source_order_id as "sourceOrderId",o.customer_name as name,o.customer_email as email,
                  o.customer_phone as phone,o.delivery_address as address from orders o join customers c on c.id=o.customer_id
             where o.id=any($1::uuid[]) order by o.id`, [legacyIds]);
        assert.equal(afterBackfill.rows.length, 2);
        assert.equal(afterBackfill.rows[0]!.sourceOrderId, legacyIds[0]);
        assert.equal(afterBackfill.rows[0]!.customerId, afterBackfill.rows[1]!.customerId,
          "the second batch reuses the profile created by the first batch");
        assert.deepEqual(afterBackfill.rows.map((row) => ({ name:row.name,email:row.email,phone:row.phone,address:row.address })),
          legacySnapshots.map(({name,email,phone,address}) => ({name,email,phone,address})), "backfill preserves historical order snapshots");

        const partialId = "00000000-0000-4000-8000-000000000030";
        const partialEmail = `partial-backfill-${randomUUID()}@example.invalid`;
        const partialAddress = { line1:"12 Synthetic Road",city:"Lagos",state:"Lagos",country:"NG" };
        const partialAttemptId = randomUUID();
        await pool.query("insert into checkout_attempts(id,idempotency_key,status,policy_version_id,product_total_kobo) values($1,$2,'ordered',$3,2500)",
          [partialAttemptId, `partial-backfill-${randomUUID()}`, currentPolicy.versionId]);
        const partialOrderReference = `AUR-PARTIAL-${randomUUID().slice(0, 8).toUpperCase()}`;
        await pool.query(
          `insert into orders(id,checkout_attempt_id,order_reference,order_status,fulfilment_status,customer_name,customer_email,customer_phone,
               delivery_address,product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
           values($1,$2,$3,'pending_payment','unfulfilled','Partial Legacy Guest',$4,'unparseable legacy phone',$5::jsonb,2500,$6,$7,now())`,
          [partialId, partialAttemptId, partialOrderReference, partialEmail, JSON.stringify(partialAddress), currentPolicy.versionId, currentPolicy.content]);
        const partialIdentity = { name:"Partial Legacy Guest",email:partialEmail,phone:"+12025550220",deliveryAddress:customer.deliveryAddress };
        const barrier = await pool.connect();
        let backfillPromise: Promise<{status:number|null;stdout:string;stderr:string}> | undefined;
        let checkoutPromise: ReturnType<CommerceService["checkout"]> | undefined;
        try {
          await barrier.query("begin");
          await lockCustomerIdentityContacts((statement, values = []) => barrier.query(statement, values), [normalizeCustomerIdentity(partialIdentity)]);
          backfillPromise = runApiScriptAsync("maintenance/backfill-customers.ts", backfillEnv, 15_000,
            ["--limit=1", `--after-id=${legacyIds[1]}`]);
          checkoutPromise = commerce.checkout(`partial-backfill-live-${randomUUID()}`, { ...payload, items:[{variantId:lockFixture.variantIds[0]!,quantity:1}],customer:partialIdentity });
          await waitForAdvisoryLockWaiters(pool, 2);
        } finally {
          await barrier.query("rollback");
          barrier.release();
        }
        assert.ok(backfillPromise && checkoutPromise);
        const [concurrentBackfill, concurrentCheckout] = await Promise.all([backfillPromise, checkoutPromise]);
        assert.equal(concurrentBackfill.status, 0, `concurrent partial-profile backfill completes: ${concurrentBackfill.stderr}`);
        assert.equal(concurrentCheckout.replay, false);
        const concurrentProfiles = await pool.query<{id:string;normalizedPhone:string|null;sourceOrderId:string|null}>(
          `select c.id,c.normalized_phone as "normalizedPhone",c.source_order_id as "sourceOrderId"
             from customers c where c.normalized_email=$1 order by c.id`, [partialEmail.toLowerCase()]);
        assert.equal(concurrentProfiles.rows.length, 2, "partial backfill and full live identity serialize but remain distinct");
        assert.equal(concurrentProfiles.rows.filter((row) => row.normalizedPhone === null).length, 1,
          "the invalid historical phone creates a partial identity while still locking its email");
        const concurrentOrderLinks = await pool.query<{customerId:string|null}>(
          "select customer_id as \"customerId\" from orders where id=$1 or order_reference=$2", [partialId,String(concurrentCheckout.data.orderReference)]);
        assert.equal(new Set(concurrentOrderLinks.rows.map((row) => row.customerId)).size, 2,
          "the full checkout cannot be incorrectly associated with a non-matchable partial profile");

        const staleId = "00000000-0000-4000-8000-000000000040";
        const staleAttemptId = randomUUID();
        const staleReference = `AUR-BACKFILL-RACE-${randomUUID().slice(0, 8).toUpperCase()}`;
        const staleEmail = `backfill-race-old-${randomUUID()}@example.invalid`;
        const correctedEmail = `backfill-race-new-${randomUUID()}@example.invalid`;
        await pool.query("insert into checkout_attempts(id,idempotency_key,status,policy_version_id,product_total_kobo) values($1,$2,'ordered',$3,2500)",
          [staleAttemptId, `backfill-race-${randomUUID()}`, currentPolicy.versionId]);
        await pool.query(
          `insert into orders(id,checkout_attempt_id,order_reference,order_status,fulfilment_status,customer_name,customer_email,customer_phone,
               delivery_address,product_total_kobo,accepted_policy_version_id,accepted_policy_content,policy_accepted_at)
           values($1,$2,$3,'pending_payment','unfulfilled','Racing Legacy Guest',$4,'+12025550230',$5::jsonb,2500,$6,$7,now())`,
          [staleId, staleAttemptId, staleReference, staleEmail, JSON.stringify(legacyAddress), currentPolicy.versionId, currentPolicy.content]);
        const correctionBarrier = await pool.connect();
        let correctionPending: Promise<{ changedFields:string[] }> | undefined;
        let staleBackfillPending: Promise<{ status:number|null;stdout:string;stderr:string }> | undefined;
        let barrierHeld = false;
        try {
          await correctionBarrier.query("begin");
          await correctionBarrier.query("select id from orders where id=$1 for update", [staleId]);
          barrierHeld = true;
          correctionPending = commerce.correctGuestOrderDetails(staleReference,
            { email: correctedEmail, phone: "+12025550231" }, "BACKFILL_RACE_CORRECTION", "synthetic-backfill-race-case");
          await waitForLockWaiters(pool, 1, "from orders where order_reference=$1 for update");
          staleBackfillPending = runApiScriptAsync("maintenance/backfill-customers.ts", backfillEnv, 15_000,
            ["--limit=1", `--after-id=${partialId}`]);
          await waitForBackfillRowLockWaiter(pool);
        } finally {
          if (barrierHeld) await correctionBarrier.query("commit");
          correctionBarrier.release();
        }
        assert.ok(correctionPending && staleBackfillPending);
        const [raceCorrection, staleBackfill] = await Promise.all([correctionPending, staleBackfillPending]);
        assert.deepEqual(raceCorrection.changedFields.sort(), ["email", "phone"]);
        assert.equal(staleBackfill.status, 0, `stale-snapshot backfill completes without taking new identity locks: ${staleBackfill.stderr}`);
        const staleReport = JSON.parse(staleBackfill.stdout.trim()) as { processed:number; batches:number; lastOrderId:string; remainingUnlinkedOrders:number };
        assert.equal(staleReport.processed, 0, "the stale candidate snapshot is skipped rather than matched under an unexpected identity lock");
        assert.equal(staleReport.batches, 1);
        assert.equal(staleReport.lastOrderId, staleId, "the UUID checkpoint advances past the examined candidate");
        assert.ok(staleReport.remainingUnlinkedOrders >= 1, "the skipped order remains visible to final reconciliation");
        assert.equal((await pool.query<{ customerId:string|null }>("select customer_id as \"customerId\" from orders where id=$1", [staleId])).rows[0]!.customerId, null);
        assert.equal(Number((await pool.query("select count(*)::int as count from customers where normalized_email=$1", [correctedEmail])).rows[0]!.count), 0,
          "the stale batch does not create a profile from the newly corrected contact");

        const catchUp = runApiScript("maintenance/backfill-customers.ts", backfillEnv, 15_000,
          ["--limit=1", `--after-id=${partialId}`]);
        assert.equal(catchUp.status, 0, `uncursored catch-up reprocesses the stale candidate: ${catchUp.stderr}`);
        const catchUpReport = JSON.parse(catchUp.stdout.trim()) as { processed:number; lastOrderId:string };
        assert.equal(catchUpReport.processed, 1);
        assert.equal(catchUpReport.lastOrderId, staleId);
        const caughtUpOrder = (await pool.query<{ customerId:string; normalizedEmail:string }>(
          `select o.customer_id as "customerId",c.normalized_email as "normalizedEmail"
             from orders o join customers c on c.id=o.customer_id where o.id=$1`, [staleId])).rows[0];
        assert.ok(caughtUpOrder);
        assert.equal(caughtUpOrder?.normalizedEmail, correctedEmail.toLowerCase(),
          "the reconciliation sweep links the order using its current contact snapshot");
      });

      await t.test("payment initiation reserves once and inquiry consumes only the exactly verified charge", async (t) => {
        const priorApiKey = process.env.BACHS_API_KEY;
        const priorOrigin = process.env.AURAY_STOREFRONT_ORIGIN;
        process.env.BACHS_API_KEY = "sandbox-integration-test-key";
        process.env.AURAY_STOREFRONT_ORIGIN = "https://storefront.example.invalid";
        t.after(() => {
          if (priorApiKey === undefined) delete process.env.BACHS_API_KEY; else process.env.BACHS_API_KEY = priorApiKey;
          if (priorOrigin === undefined) delete process.env.AURAY_STOREFRONT_ORIGIN; else process.env.AURAY_STOREFRONT_ORIGIN = priorOrigin;
        });
        const payableFixture = await makeFixture(`payment-${randomUUID().slice(0, 8)}`, [5]);
        const payableKey = `payment-init-${randomUUID()}`;
        const payableOrder = await commerce.checkout(payableKey, { ...payload, items: [{ variantId: payableFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(payableOrder.replay, false);
        if (payableOrder.replay) assert.fail("new payment test order must return its token");
        const payableReference = String(payableOrder.data.orderReference);
        const paymentToken = String(payableOrder.data.paymentInitiationToken);
        const originalInitiate = async () => ({ providerSessionId: "chk_payment_integration", checkoutUrl: "https://sandbox-checkout.bachs.io/session/payment-integration", expiresAt: new Date(Date.now() + 60_000), status: "open" });
        let providerInitiations = 0;
        let webhookVerifications = 0;
        const gateway = {
          initiateCheckout: async () => { providerInitiations += 1; return originalInitiate(); },
          getPaymentStatus: async () => ({ eventId: "", type: "inquiry", status: "pending" as const }),
          getCheckoutSession: async (checkoutId: string) => ({
            checkoutId, status: "completed", paymentStatus: "succeeded", amount: "100.00", currency: "NGN",
            reference: payableReference, chargeId: "ch_payment_integration", chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN",
          }),
          getPayment: async () => ({ paymentId: "ch_payment_integration", checkoutId: "chk_payment_integration", status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
          normalizePaymentEvent: () => ({ eventId: "evt_payment_integration", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: "chk_payment_integration", chargeId: "ch_payment_integration", orderReference: payableReference,
            amount: "100.00", currency: "NGN" }),
          verifyWebhook: () => { webhookVerifications += 1; return true; },
          initiateRefund: async () => ({ providerRefundId: "", status: "unknown" as const, amount: null, currency: "NGN" }),
          getRefundStatus: async () => ({ providerRefundId: "", status: "unknown" as const, amount: null, currency: "NGN" }),
        };
        const payments = new PaymentService(database, inventory, gateway as never);
        const [firstInitiation, duplicateInitiation] = await Promise.all([
          payments.initiate(payableReference, paymentToken),
          payments.initiate(payableReference, paymentToken),
        ]);
        assert.equal(providerInitiations, 1, "concurrent calls dispatch only one provider checkout");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [payableFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "provider dispatch begins only after stock is reserved exactly once");
        assert.ok([firstInitiation, duplicateInitiation].some((result) => result.checkoutUrl === "https://sandbox-checkout.bachs.io/session/payment-integration"));
        assert.ok([firstInitiation, duplicateInitiation].some((result) => result.recovery === "payment_status_inquiry"));
        await assert.rejects(payments.initiate(payableReference, String(payableOrder.data.guestAccessToken)), (error: unknown) => statusCode(error) === 404,
          "the read-only guest token cannot initiate payment");

        const rawEvent = Buffer.from(JSON.stringify({ id: "evt_payment_integration", type: "collection.succeeded", data: {
          checkout_id: "chk_payment_integration", payment_id: "ch_payment_integration", reference: payableReference,
          amount: "100.00", currency: "NGN",
        } }));
        assert.deepEqual(await payments.receiveWebhook(rawEvent, "signed-test-value", undefined), { accepted: true, duplicate: false });
        assert.deepEqual(await payments.receiveWebhook(rawEvent, "signed-test-value", undefined), { accepted: true, duplicate: true });
        assert.equal(webhookVerifications, 2, "even duplicate deliveries must pass signature verification");

        const concurrentReconcile = await Promise.all([payments.reconcilePending(), payments.reconcilePending()]);
        assert.equal(concurrentReconcile.reduce((sum, result) => sum + result.succeeded, 0), 1,
          "a concurrent reconciliation lease consumes the successful payment once");
        const settled = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; onHand: number; reserved: number; providerAmount: string; paidAmount: string; feeAmount: string; feePaidBy: string }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",
                  pa.provider_amount as "providerAmount",pa.provider_amount_paid as "paidAmount",
                  pa.provider_fee_amount as "feeAmount",pa.provider_fee_paid_by as "feePaidBy",
                  vs.on_hand as "onHand",vs.reserved
           from orders o join payment_attempts pa on pa.order_id=o.id
           join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [payableReference])).rows[0]!;
        assert.equal(settled.orderStatus, "paid");
        assert.equal(settled.paymentStatus, "succeeded");
        assert.equal(settled.reservationStatus, "consumed");
        assert.equal(settled.providerAmount, "100.00", "provider base amount remains distinct from the customer's fee-inclusive payment");
        assert.equal(settled.paidAmount, "102.00");
        assert.equal(settled.feeAmount, "2.00");
        assert.equal(settled.feePaidBy, "customer");
        assert.equal(settled.onHand, 1);
        assert.equal(settled.reserved, 0);
        const delayedFailurePayments = new PaymentService(database, inventory, {
          ...gateway,
          normalizePaymentEvent: () => ({ eventId: "evt_payment_delayed_failure", type: "collection.failed", status: "failed" as const,
            providerSessionId: "chk_payment_integration", orderReference: payableReference, amount: "100.00", currency: "NGN" }),
        } as never);
        const delayedFailureEvent = Buffer.from(JSON.stringify({ id: "evt_payment_delayed_failure", type: "collection.failed", data: {
          checkout_id: "chk_payment_integration", reference: payableReference, amount: "100.00", currency: "NGN",
        } }));
        assert.deepEqual(await delayedFailurePayments.receiveWebhook(delayedFailureEvent, "signed-test-value", undefined),
          { accepted: true, duplicate: false });
        assert.deepEqual(await delayedFailurePayments.reconcilePending(), { scanned: 0, succeeded: 0, held: 0, closed: 0 },
          "a delayed failure event cannot re-open a terminally successful payment for reconciliation");
        const afterDelayedFailure = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; onHand: number; reserved: number }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",vs.on_hand as "onHand",vs.reserved
           from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [payableReference])).rows[0]!;
        assert.deepEqual(afterDelayedFailure, { orderStatus: "paid", paymentStatus: "succeeded", reservationStatus: "consumed", onHand: 1, reserved: 0 },
          "a delayed failure webhook cannot reverse a verified payment or restore consumed inventory");
        const paidOrderId = (await pool.query<{ id: string }>("select id from orders where order_reference=$1", [payableReference])).rows[0]!.id;
        const paidNotification = (await pool.query<{ count: number; eventType: string; orderStatus: string | null }>(
          `select count(*)::int as count,min(event_type) as "eventType",min(payload->>'orderStatus') as "orderStatus"
           from email_outbox where idempotency_key=$1`, [`cod409:order-paid:${paidOrderId}`])).rows[0]!;
        assert.equal(paidNotification.count, 1, "a verified paid transition atomically enqueues one paid notification");
        assert.equal(paidNotification.eventType, "guest_order.paid");
        assert.equal(paidNotification.orderStatus, "paid");
        const ownerPaidNotification = (await pool.query<{ count: number; eventType: string; recipient: string; payload: Record<string, unknown> }>(
          `select count(*)::int as count,min(event_type) as "eventType",min(recipient) as recipient,
             (array_agg(payload order by created_at))[1] as payload
           from email_outbox where idempotency_key=$1`, [`cod477:owner-order-paid:${paidOrderId}`])).rows[0]!;
        assert.equal(ownerPaidNotification.count, 1, "verified payment atomically enqueues one owner notification");
        assert.equal(ownerPaidNotification.eventType, "admin_order.paid");
        assert.equal(ownerPaidNotification.recipient, (await pool.query("select email from admin_users where id=1")).rows[0]!.email,
          "the owner login email is authoritative and separate from the support address");
        const { orderDate: serializedOrderDate, ...ownerPaidDetails } = ownerPaidNotification.payload;
        assert.deepEqual(ownerPaidDetails, {
          orderId: paidOrderId, orderReference: payableReference, customerName: "Guest Checkout Test",
          productTotalKobo: "10000", purchasedItemCount: 4,
        });
        assert.equal(new Date(String(serializedOrderDate)).toISOString(),
          (await pool.query("select created_at from orders where id=$1", [paidOrderId])).rows[0]!.created_at.toISOString());
        assert.equal(JSON.stringify(ownerPaidNotification.payload).includes(String(payableOrder.data.guestAccessToken)), false,
          "owner paid-order notification does not store the private guest receipt token");
        await pool.query("update orders set fulfilment_status='processing' where id=$1", [paidOrderId]);
        const fulfilmentNotification = (await pool.query<{ eventType: string; status: string }>(
          `select event_type as "eventType",payload->>'fulfilmentStatus' as status from email_outbox
           where idempotency_key=$1`, [`cod409:fulfilment-status:${paidOrderId}:processing`])).rows[0]!;
        assert.deepEqual(fulfilmentNotification, { eventType: "guest_order.status", status: "processing" });
        assert.equal(Number((await pool.query("select count(*)::int as count from provider_webhook_events where provider_event_id='evt_payment_integration' and processing_status='processed'")).rows[0]!.count), 1);

        await t.test("owner refund persists one intent, survives concurrent replay and never changes payment or inventory", async (t) => {
          const paymentAttemptId = String((await pool.query("select id from payment_attempts where order_id=(select id from orders where order_reference=$1)", [payableReference])).rows[0]!.id);
          let providerRefundCalls = 0;
          let refundState: "pending" | "succeeded" = "pending";
          let refundFeeAmount = "0.00";
          let releaseProviderCall!: () => void;
          let providerCallStarted!: () => void;
          const providerGate = new Promise<void>((resolve) => { releaseProviderCall = resolve; });
          const providerStarted = new Promise<void>((resolve) => { providerCallStarted = resolve; });
          const firstRefundState: { task?: Promise<Record<string, unknown>> } = {};
          t.after(async () => {
            releaseProviderCall();
            if (firstRefundState.task) await firstRefundState.task.catch(() => undefined);
          });
          let acceptedIdentity: { chargeId: string; reference: string } | undefined;
          let refundStatusLookups = 0;
          let lastRefundStatusId: string | undefined;
          let providerRefundIdempotencyKey: string | undefined;
          let failRefundStatusOnce = false;
           let refundStatusGate: Promise<void> | null = null;
           let refundStatusStarted: (() => void) | null = null;
           let failRefundPreflightOnce = true;
          const refundGateway = {
            ...gateway,
            getMerchantIdentity: async () => ({ id: "acct_sandbox_test" }),
             getPayment: async () => {
               if (failRefundPreflightOnce) {
                 failRefundPreflightOnce = false;
                 throw new ProviderError("Bachs", "ambiguous", true);
               }
               return gateway.getPayment();
             },
            initiateRefund: async (input: { chargeId: string; reference: string; idempotencyKey: string }) => {
              providerRefundCalls += 1;
              if (providerRefundIdempotencyKey) assert.equal(input.idempotencyKey, providerRefundIdempotencyKey,
                "dispatch recovery reuses Bachs's original idempotency key");
              else providerRefundIdempotencyKey = input.idempotencyKey;
              acceptedIdentity = input;
              providerCallStarted();
              await providerGate;
              return { providerRefundId: "rf_payment_integration", status: "pending" as const, chargeId: input.chargeId,
                reference: input.reference, requestedAmount: "100.00", refundedAmount: "0.00", amount: "100.00", currency: "NGN", feeAmount: "2.00", feeBearer: "customer" };
            },
            getRefundStatus: async (providerRefundId: string) => { lastRefundStatusId = providerRefundId; refundStatusLookups += 1; if (refundStatusGate) { refundStatusStarted?.(); await refundStatusGate; } if (failRefundStatusOnce) { failRefundStatusOnce = false; throw new ProviderError("Bachs", "retryable", true); } return ({ providerRefundId: "rf_payment_integration", status: refundState,
              chargeId: "ch_payment_integration", reference: acceptedIdentity?.reference,
              requestedAmount: "100.00", refundedAmount: refundState === "succeeded" ? "100.00" : "0.00", amount: "100.00", currency: "NGN", feeAmount: refundFeeAmount, feeBearer: "org" }); },
            getRefundByCharge: async () => null,
            normalizeRefundEvent: (payload: unknown) => {
              const root = payload as { id?: string; type?: string };
              const includesRefundId = root.id === "evt_refund_signed_id_hint";
              return { eventId: root.id ?? "evt_refund_test", type: root.type ?? "refund.paid", status: "succeeded" as const,
                ...(includesRefundId ? { providerRefundId: "rf_payment_integration" } : {}),
                reference: acceptedIdentity?.reference, chargeId: "ch_payment_integration" };
            },
          };
          const refunds = new RefundService(pool, refundGateway as never);
          const reviewBeforeRefund = await refunds.listReviewPayments();
          const eligiblePayment = reviewBeforeRefund.data.find((payment) => payment.paymentAttemptId === paymentAttemptId);
          assert.equal(eligiblePayment?.eligible, true, "the authenticated review contract marks a stored, refund-capable NGN card payment eligible");
          assert.equal(eligiblePayment?.amountKobo, "10000");
          assert.equal(eligiblePayment?.maxRefundAmountKobo, "10000", "the backend caps the review amount at its immutable product total");
          assert.equal(eligiblePayment?.currency, "NGN");
          assert.equal(eligiblePayment?.canRetry, false, "new eligible payments do not advertise a retry capability");
          const idempotencyKey = `refund-concurrent-${randomUUID()}`;
          const input = { paymentAttemptId, amountKobo: "10000", idempotencyKey, reason: "owner approved product refund", confirmed: true, adminId: 1 };
          await assert.rejects(() => refunds.create({ ...input, idempotencyKey: `refund-product-cap-${randomUUID()}`, amountKobo: "10001" }),
            (error: unknown) => {
              const response = typeof error === "object" && error !== null && "getResponse" in error && typeof (error as { getResponse?: unknown }).getResponse === "function"
                ? (error as { getResponse(): unknown }).getResponse() : null;
              return statusCode(error) === 409 && typeof response === "object" && response !== null && "code" in response &&
                (response as { code?: unknown }).code === "REFUND_NOT_ELIGIBLE";
            }, "an amount above the immutable product total is rejected before a refund exists");
           const retryablePreflight = await refunds.create(input);
           assert.equal((retryablePreflight as { status: string }).status, "requested",
             "a transient eligibility inquiry failure remains retryable while the refund is undispatched");
           const reviewWithActiveRequest = (await refunds.listReviewPayments()).data.find((payment) => payment.paymentAttemptId === paymentAttemptId);
           assert.equal(reviewWithActiveRequest?.eligible, false, "an active refund intent disables a second owner request");
           assert.equal(reviewWithActiveRequest?.refund?.status, "requested");
           assert.equal(reviewWithActiveRequest?.canRetry, false, "active refund state disables replacement attempts");
           const preflightRequestId = String((await pool.query("select id from refund_requests where idempotency_key=$1", [idempotencyKey])).rows[0]!.id);
           const initialAudit = await refunds.listReviewHistory(paymentAttemptId);
           assert.ok(initialAudit.data.some((event) => event.eventType === "refund.requested" && event.refundRequestId === preflightRequestId),
             "payment-scoped audit reads include request identity and only events for this payment attempt");
           assert.equal(providerRefundCalls, 0, "a failed preflight never calls the refund endpoint");
           const persistedPreflight = await pool.query(
             "select count(*)::int as count from refund_attempts where refund_request_id=(select id from refund_requests where idempotency_key=$1) and status='requested' and dispatched_at is null",
             [idempotencyKey],
           );
           assert.equal(Number(persistedPreflight.rows[0]!.count), 1, "retryable preflight evidence preserves an undispatched request");
           const originalBachsKey = process.env.BACHS_API_KEY;
           process.env.BACHS_API_KEY = "rotated-sandbox-key-for-undispatched-test";
           const retiredPreflight = await refunds.create(input);
           assert.equal((retiredPreflight as { status: string }).status, "cancelled",
             "a same-key replay retires an undispatched request after its provider write scope changes");
           assert.equal(providerRefundCalls, 0, "retiring an unsent intent never calls Bachs");
          process.env.BACHS_API_KEY = originalBachsKey;
          const activeInput = { ...input, idempotencyKey: `refund-concurrent-${randomUUID()}`, retryOfRefundId: preflightRequestId };
          const firstRefund = refunds.create(activeInput);
          firstRefundState.task = firstRefund;
          const providerDispatchStarted = await Promise.race([
            providerStarted.then(() => true),
            firstRefund.then(() => false, () => false),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
          ]);
          assert.equal(providerDispatchStarted, true, "first refund must reach provider gate before replay assertions");
           process.env.BACHS_API_KEY = originalBachsKey;
          const replayRefund = await refunds.create(activeInput);
          assert.equal((replayRefund as { status: string }).status, "pending");
          assert.equal(providerRefundCalls, 1, "a concurrent same-key replay cannot dispatch another provider refund");
           const refundWebhook = Buffer.from(JSON.stringify({ type: "refund.paid", id: "evt_refund_test" }));
          releaseProviderCall();
          const createdRefund = await firstRefund;
          assert.equal((createdRefund as { status: string }).status, "pending");
          assert.equal(providerRefundCalls, 1);
          const createdRequestId = String((createdRefund as { id: string }).id);
          const createdAttemptId = String((await pool.query("select id from refund_attempts where refund_request_id=$1", [createdRequestId])).rows[0]!.id);
           assert.equal((await pool.query<{ fee_policy_version: number }>("select fee_policy_version from refund_attempts where id=$1", [createdAttemptId])).rows[0]?.fee_policy_version, 2,
             "new refund attempts persist the zero-additional-fee policy version");
          await assert.rejects(() => pool.query(
            `update refund_attempts set status='succeeded',provider_currency='NGN',provider_amount='100.00',refunded_amount='100.00',provider_fee_amount='2.00',provider_fee_bearer='org' where id=$1`,
            [createdAttemptId],
          ), (error: unknown) => typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "23514",
          "database policy prevents a rolled-back older API from confirming a v2 intent with a nonzero fee");
          await assert.rejects(() => pool.query(
            `update refund_attempts set status='succeeded',dispatch_fee_bearer='org',provider_currency=null,provider_amount='100.00',refunded_amount='100.00',provider_fee_amount='0.00',provider_fee_bearer='org' where id=$1`,
            [createdAttemptId],
          ), (error: unknown) => typeof error === "object" && error !== null && "code" in error && "constraint" in error &&
            (error as { code?: unknown; constraint?: unknown }).code === "23514" &&
            (error as { code?: unknown; constraint?: unknown }).constraint === "refund_attempts_v2_success_fee_evidence_check",
          "the success-evidence check rejects NULL currency rather than accepting PostgreSQL's unknown result");

          await pool.query(
            `update refund_attempts set dispatch_fee_bearer='org',provider_currency='NGN',provider_amount='100.00',refunded_amount='0.00',provider_fee_amount='0.00',provider_fee_bearer='org' where id=$1`,
            [createdAttemptId],
          );
          const olderWriter = await pool.connect();
          try {
            await olderWriter.query("begin");
            await olderWriter.query(
              `update refund_attempts set status='succeeded',provider_currency=coalesce($2,provider_currency),
                 provider_amount=coalesce($3,provider_amount),refunded_amount=coalesce($4,refunded_amount),
                 provider_fee_amount=coalesce($5,provider_fee_amount),provider_fee_bearer=coalesce($6,provider_fee_bearer)
               where id=$1`,
              [createdAttemptId, "NGN", "100.00", "100.00", null, null],
            );
            await olderWriter.query("update refund_requests set status='succeeded' where id=$1", [createdRequestId]);
            await olderWriter.query(
              `insert into refund_events(refund_request_id,refund_attempt_id,event_type,status,details)
               values($1,$2,'provider.refund_succeeded','succeeded',$3::jsonb)`,
              [createdRequestId, createdAttemptId, JSON.stringify({ currency: "NGN", feeAmount: null, feeBearer: null })],
            );
            await assert.rejects(() => olderWriter.query("commit"),
              (error: unknown) => typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "23514",
              "the deferred database guard rejects an older writer whose final inquiry omitted fee evidence despite a zero-fee acknowledgment");
          } finally {
            await olderWriter.query("rollback").catch(() => undefined);
            olderWriter.release();
          }
          const rollbackSafeState = (await pool.query<{ requestStatus: string; attemptStatus: string; feeAmount: string | null }>(
            `select rr.status as "requestStatus",ra.status as "attemptStatus",ra.provider_fee_amount as "feeAmount"
             from refund_requests rr join refund_attempts ra on ra.refund_request_id=rr.id where ra.id=$1`, [createdAttemptId])).rows[0]!;
          assert.deepEqual(rollbackSafeState, { requestStatus: "pending", attemptStatus: "pending", feeAmount: "0.00" },
            "the failed older-writer transaction leaves the acknowledged intent pending");
          await pool.query(
            `with event_time as (select clock_timestamp() as at)
             insert into refund_events (refund_request_id,refund_attempt_id,event_type,status,details,recorded_at)
             select $1,$2,'refund.pagination_test','pending','{}'::jsonb,event_time.at from event_time cross join generate_series(1,55)`,
            [createdRequestId, createdAttemptId],
          );
          const paymentAuditTotal = Number((await pool.query<{ count: string }>(
            `select count(*)::text as count from refund_events re join refund_requests rr on rr.id=re.refund_request_id where rr.payment_attempt_id=$1`,
            [paymentAttemptId],
          )).rows[0]!.count);
          const firstAuditPage = await refunds.listReviewHistory(paymentAttemptId);
          assert.equal(firstAuditPage.data.length, 50, "one audit response is bounded to fifty events");
          assert.ok(firstAuditPage.nextCursor);
          assert.ok(firstAuditPage.data.every((event) => [preflightRequestId, createdRequestId].includes(event.refundRequestId)),
            "each payment-scoped audit event remains attached to a request for that payment");
          const secondAuditPage = await refunds.listReviewHistory(paymentAttemptId, firstAuditPage.nextCursor!);
          assert.equal(firstAuditPage.data.length + secondAuditPage.data.length, paymentAuditTotal,
            "same-timestamp keyset pages return the complete payment history");
          const firstIds = new Set(firstAuditPage.data.map((event) => event.id));
          assert.ok(secondAuditPage.data.every((event) => !firstIds.has(event.id)), "same-timestamp keyset pages do not skip or duplicate events");
          await assert.rejects(() => refunds.listReviewHistory(randomUUID(), firstAuditPage.nextCursor!),
            (error: unknown) => statusCode(error) === 400, "a cursor from one payment cannot be used to read another payment's audit history");
          const refundStatus = await refunds.get(createdRequestId) as { auditHistory?: unknown; canRetry?: boolean };
          assert.equal("auditHistory" in refundStatus, false, "refund status reads never leak an unbounded audit array");
          const dispatchFeeEvidence = await pool.query<{ dispatch_fee_bearer: string; mismatch_count: number }>(
            `select ra.dispatch_fee_bearer, count(re.id)::int as mismatch_count from refund_attempts ra
             left join refund_events re on re.refund_attempt_id=ra.id and re.event_type='provider.refund_fee_policy_mismatch'
             where ra.refund_request_id=(select id from refund_requests where idempotency_key=$1)
             group by ra.dispatch_fee_bearer`, [activeInput.idempotencyKey]);
          assert.deepEqual(dispatchFeeEvidence.rows[0], { dispatch_fee_bearer: "org", mismatch_count: 1 },
            "a contradictory provider fee report is audited without replacing the fee bearer used at dispatch");
          failRefundStatusOnce = true;
           await assert.rejects(() => refunds.receiveWebhook(refundWebhook, "signed-test-value", undefined),
             (error: unknown) => statusCode(error) === 503,
             "a transient refund inquiry failure returns 503 so Bachs retries the signed delivery");
          assert.equal((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_refund_test'")).rows[0]!.processing_status, "received",
            "a transient refund inquiry failure keeps a signed completion webhook retryable");
           await assert.rejects(() => refunds.receiveWebhook(refundWebhook, "signed-test-value", undefined),
             (error: unknown) => statusCode(error) === 503,
             "a pending provider inquiry keeps a signed completion webhook retryable");
           assert.equal((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_refund_test'")).rows[0]!.processing_status, "received",
             "a signed event is not marked processed while the refund remains pending");
           await pool.query("update refund_attempts set fee_policy_version=1 where id=$1", [createdAttemptId]);
           refundFeeAmount = "2.00";
           refundState = "succeeded";
           await refunds.receiveWebhook(refundWebhook, "signed-test-value", undefined);
          assert.equal((await refunds.get(createdRequestId) as { status: string }).status, "succeeded",
            "a historical organization-borne intent preserves its original full-recipient confirmation terms even with a nonzero fee");
          await pool.query("update refund_attempts set provider_currency=null where id=$1", [createdAttemptId]);
          assert.equal((await pool.query(`select fact."refundedAmountKobo" from (${financialFactsSql}) fact where fact."refundRequestId"=$1`, [createdRequestId])).rows[0]?.refundedAmountKobo,
            "10000", "legacy NGN refund facts remain visible when the provider omitted currency but the persisted request and signed success event establish NGN");
          assert.equal((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_refund_test'")).rows[0]!.processing_status, "processed",
            "redelivery runs the refund inquiry through to a terminal outcome");

           await pool.query("update refund_attempts set provider_refund_id=null where refund_request_id=(select id from refund_requests where idempotency_key=$1)",
             [activeInput.idempotencyKey]);
           await pool.query("update refund_requests set status='pending' where idempotency_key=$1", [activeInput.idempotencyKey]);
           await pool.query("update refund_attempts set status='pending',reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=(select id from refund_requests where idempotency_key=$1)",
             [activeInput.idempotencyKey]);
           refundState = "pending";
           const activeRequestId = String((await pool.query("select id from refund_requests where idempotency_key=$1", [activeInput.idempotencyKey])).rows[0]!.id);
           process.env.BACHS_API_KEY = originalBachsKey;
           await pool.query("update refund_attempts set provider_refund_id=null where refund_request_id=$1", [activeRequestId]);
           await refunds.reconcile(activeRequestId, 1);
           assert.equal(providerRefundCalls, 2, "a dispatch marker followed by a confirmed by-charge miss recovers with Bachs's same idempotency key");
           assert.equal((await pool.query("select provider_refund_id from refund_attempts where refund_request_id=$1", [activeRequestId])).rows[0]!.provider_refund_id,
             "rf_payment_integration", "the recovered provider acknowledgment is persisted after identity validation");
           process.env.BACHS_API_KEY = "rotated-sandbox-key-for-test";
           await pool.query("update refund_requests set status='pending' where id=$1", [activeRequestId]);
           await pool.query("update refund_attempts set status='pending',provider_refund_id=null,reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=$1", [activeRequestId]);
           const callsBeforeRotatedWriteRecovery = providerRefundCalls;
           await refunds.reconcile(activeRequestId, 1);
           assert.equal(providerRefundCalls, callsBeforeRotatedWriteRecovery,
             "a confirmed by-charge miss after API key rotation remains read-only");
           assert.equal((await refunds.get(activeRequestId) as { status: string }).status, "ambiguous",
             "a replacement write scope cannot replay the original refund POST");
           process.env.BACHS_API_KEY = originalBachsKey;
           await pool.query("update refund_requests set status='pending' where id=$1", [activeRequestId]);
           await pool.query("update refund_attempts set status='pending',provider_refund_id=null,reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=$1", [activeRequestId]);
           lastRefundStatusId = undefined;
           const refundWritesBeforeSignedHint = providerRefundCalls;
           const signedRefundHint = Buffer.from(JSON.stringify({ type: "refund.paid", id: "evt_refund_signed_id_hint" }));
           await assert.rejects(() => refunds.receiveWebhook(signedRefundHint, "signed-test-value", undefined),
             (error: unknown) => statusCode(error) === 503,
             "an identified but still-pending signed refund remains retryable");
           assert.equal(lastRefundStatusId, "rf_payment_integration",
             "status inquiry uses the provider refund ID from the verified signed event");
           assert.equal(providerRefundCalls, refundWritesBeforeSignedHint,
             "an identified signed refund prevents by-charge miss recovery from replaying the POST");
           assert.equal((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_refund_signed_id_hint'")).rows[0]!.processing_status,
             "received", "a nonterminal identified refund remains retryable");
           refundState = "succeeded";
           await refunds.receiveWebhook(signedRefundHint, "signed-test-value", undefined);
           assert.equal((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_refund_signed_id_hint'")).rows[0]!.processing_status,
             "processed", "the signed hint is completed after status inquiry confirms a terminal result");

           const concurrentWebhook = Buffer.from(JSON.stringify({ type: "refund.paid", id: "evt_refund_claim_fence" }));
           let releaseFirstWebhook!: () => void;
           let firstWebhookClaimed!: () => void;
           const firstWebhookGate = new Promise<void>((resolve) => { releaseFirstWebhook = resolve; });
           const firstWebhookEntered = new Promise<void>((resolve) => { firstWebhookClaimed = resolve; });
           let releaseStatusInquiry!: () => void;
           let statusInquiryStarted!: () => void;
           const statusInquiryGate = new Promise<void>((resolve) => { releaseStatusInquiry = resolve; });
           const statusInquiryEntered = new Promise<void>((resolve) => { statusInquiryStarted = resolve; });
           let webhookReconcileCalls = 0;
           class ReclaimingRefundService extends RefundService {
             override async reconcile(requestId: string, adminId: number | null): Promise<boolean> {
               webhookReconcileCalls += 1;
               if (webhookReconcileCalls === 1) { firstWebhookClaimed(); await firstWebhookGate; }
               return super.reconcile(requestId, adminId);
             }
           }
           const fencedRefunds = new ReclaimingRefundService(pool, refundGateway as never);
           const deliveries: { first?: Promise<{ received: true }>; second?: Promise<{ received: true }> } = {};
           const waitForGate = async (signal: Promise<void>, delivery: Promise<{ received: true }>, label: string) => {
             let timer: ReturnType<typeof setTimeout> | undefined;
             const settledTooSoon = delivery.then(
               () => { throw new Error(`${label} completed before reaching its gate`); },
               () => { throw new Error(`${label} rejected before reaching its gate`); },
             );
             try {
               await Promise.race([signal, settledTooSoon, new Promise<void>((_resolve, reject) => {
                 timer = setTimeout(() => reject(new Error(`${label} did not reach its gate within 5 seconds`)), 5_000);
               })]);
             } finally {
               if (timer) clearTimeout(timer);
             }
           };
           t.after(async () => {
             releaseFirstWebhook();
             releaseStatusInquiry();
             refundStatusGate = null;
             refundStatusStarted = null;
             await Promise.all([deliveries.first, deliveries.second].filter((delivery): delivery is Promise<{ received: true }> => !!delivery)
               .map((delivery) => delivery.catch(() => undefined)));
           });
           await pool.query("update refund_requests set status='pending' where idempotency_key=$1", [activeInput.idempotencyKey]);
           await pool.query("update refund_attempts set status='pending',reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=(select id from refund_requests where idempotency_key=$1)",
             [activeInput.idempotencyKey]);
           deliveries.first = fencedRefunds.receiveWebhook(concurrentWebhook, "signed-test-value", undefined);
           await waitForGate(firstWebhookEntered, deliveries.first, "first refund webhook delivery");
           const firstClaim = (await pool.query<{ processing_claim_token: string }>(
             "select processing_claim_token from provider_webhook_events where provider_event_id='evt_refund_claim_fence'")).rows[0]!.processing_claim_token;
           await assert.rejects(() => fencedRefunds.receiveWebhook(concurrentWebhook, "signed-test-value", undefined),
             (error: unknown) => statusCode(error) === 503,
             "a duplicate delivery inside the active processing lease receives a retryable failure");
           assert.equal((await pool.query("select processing_claim_token from provider_webhook_events where provider_event_id='evt_refund_claim_fence'")).rows[0]!.processing_claim_token,
             firstClaim, "an in-window duplicate cannot replace the active delivery's claim");
           await pool.query("update provider_webhook_events set processing_attempted_at=clock_timestamp()-interval '61 seconds' where provider_event_id='evt_refund_claim_fence'");
           refundStatusGate = statusInquiryGate;
           refundStatusStarted = statusInquiryStarted;
           deliveries.second = fencedRefunds.receiveWebhook(concurrentWebhook, "signed-test-value", undefined);
           await waitForGate(statusInquiryEntered, deliveries.second, "reclaimed refund webhook inquiry");
           const secondClaim = (await pool.query<{ processing_claim_token: string; processing_status: string }>(
             "select processing_claim_token,processing_status from provider_webhook_events where provider_event_id='evt_refund_claim_fence'")).rows[0]!;
           assert.equal(secondClaim.processing_status, "processing");
           assert.notEqual(secondClaim.processing_claim_token, firstClaim, "reclaiming a stale webhook creates a new claim token");
           releaseFirstWebhook();
           await assert.rejects(() => deliveries.first, (error: unknown) => statusCode(error) === 503,
             "the stale delivery cannot acknowledge a refund lease owned by the newer delivery");
           const claimAfterStaleCompletion = (await pool.query<{ processing_claim_token: string; processing_status: string }>(
             "select processing_claim_token,processing_status from provider_webhook_events where provider_event_id='evt_refund_claim_fence'")).rows[0]!;
           assert.equal(claimAfterStaleCompletion.processing_status, "processing");
           assert.equal(claimAfterStaleCompletion.processing_claim_token, secondClaim.processing_claim_token,
             "a stale delivery cannot reset the newer delivery's webhook claim");
           releaseStatusInquiry();
           await deliveries.second;
           refundStatusGate = null;
           refundStatusStarted = null;
           assert.equal((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_refund_claim_fence'")).rows[0]!.processing_status,
             "processed", "the current claim owner completes the signed event");

          await pool.query("update refund_requests set provider_merchant_id=null where idempotency_key=$1", [activeInput.idempotencyKey]);
          process.env.BACHS_API_KEY = "rotated-sandbox-key-for-test";
          refundState = "succeeded";
          const completedRefund = await refunds.create(activeInput);
          process.env.BACHS_API_KEY = originalBachsKey;
          assert.equal((completedRefund as { status: string }).status, "succeeded");
          const priorCustomerReads = process.env.CUSTOMERS_READS_ENABLED;
          process.env.CUSTOMERS_READS_ENABLED = "true";
          t.after(() => { if (priorCustomerReads === undefined) delete process.env.CUSTOMERS_READS_ENABLED; else process.env.CUSTOMERS_READS_ENABLED = priorCustomerReads; });
          const customerId = String((await pool.query("select customer_id from orders where order_reference=$1", [payableReference])).rows[0]!.customer_id);
          const customerMetrics = await new CustomersService(pool).detail(customerId, 1, 25);
          assert.equal(customerMetrics.paidOrderCount, 1, "a verified successful capture counts once even after its refund");
          assert.equal(customerMetrics.returningCustomer, false, "only one verified paid order is not returning");
          assert.equal(customerMetrics.netProductSpendKobo, "0", "confirmed full refunds remove product principal from net spend");
          const metricOrder = customerMetrics.orders.find((row) => row.orderReference === payableReference);
          assert.equal(metricOrder?.successfullyPaid, true);
          assert.equal(metricOrder?.netProductSpendKobo, "0");
          assert.equal(providerRefundCalls, 2, "pending reconciliation uses inquiry; only the explicit by-charge miss recovery replays the same idempotent POST");
          assert.equal(refundStatusLookups >= 2, true, "same-merchant inquiry reconciles after key rotation and under the saved fee policy");
          await assert.rejects(() => refunds.create({ ...activeInput, amountKobo: "9999" }), (error: unknown) => statusCode(error) === 409,
            "reusing the same idempotency key with a different amount is rejected");
           assert.equal(Number((await pool.query("select count(*)::int as count from refund_requests where payment_attempt_id=$1", [paymentAttemptId])).rows[0]!.count), 2,
             "the safely retired unsent request remains auditable beside the replacement intent");
           assert.equal((await pool.query("select status from refund_requests where idempotency_key=$1", [idempotencyKey])).rows[0]!.status, "cancelled");
          assert.equal(Number((await pool.query("select count(*)::int as count from refund_attempts where refund_request_id=(select id from refund_requests where idempotency_key=$1)", [activeInput.idempotencyKey])).rows[0]!.count), 1);
          await assert.rejects(() => refunds.create({ ...activeInput, idempotencyKey: `refund-second-${randomUUID()}` }), (error: unknown) => statusCode(error) === 409,
            "a new client idempotency key cannot bypass Bachs' one-refund-per-charge rule");
          await assert.rejects(() => refunds.create({ ...activeInput, idempotencyKey: `refund-no-confirm-${randomUUID()}`, confirmed: false }), (error: unknown) => statusCode(error) === 400);

          const afterRefund = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; onHand: number; reserved: number }>(
            `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",vs.on_hand as "onHand",vs.reserved
             from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
             join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [payableReference])).rows[0]!;
          assert.deepEqual(afterRefund, { orderStatus: "paid", paymentStatus: "succeeded", reservationStatus: "consumed", onHand: 1, reserved: 0 },
            "a refund does not reverse the original payment, order or inventory consumption");
           assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_type='refund_request' and entity_id=(select id::text from refund_requests where idempotency_key=$1)", [activeInput.idempotencyKey])).rows[0]!.count) >= 3, true,
            "request, dispatch and provider outcomes are all auditable");
          await pool.query("update refund_requests set status='pending',provider_merchant_id='acct_sandbox_test' where id=$1", [activeRequestId]);
          await pool.query("update refund_attempts set status='pending',provider_refund_id='rf_payment_integration',reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=$1", [activeRequestId]);
          const adapterCalls: string[] = [];
          let adapterRefundInquiry = 0;
          const bachsGateway = new BachsPaymentGateway({ apiKey: "sandbox-test-key", environment: "sandbox" }, async (input) => {
            const url = String(input);
            adapterCalls.push(new URL(url).pathname);
            if (url.endsWith("/v1/accounts/me")) return new Response(JSON.stringify({ account: { id: "acct_sandbox_test" } }), { status: 200 });
            adapterRefundInquiry += 1;
            return new Response(JSON.stringify({ refund: adapterRefundInquiry === 1 ? {
              refund_id: "rf_payment_integration", charge_id: "ch_payment_integration", reference: acceptedIdentity?.reference,
              status: "failed", requested_amount: "100.00", refunded_amount: "1.001", refund_fee_amount: "0.00", fee_bearer: "org",
            } : {
              refund_id: "rf_payment_integration", charge_id: "ch_payment_integration", reference: acceptedIdentity?.reference,
              status: "paid", requested_amount: "100.00", refunded_amount: "100.00", refund_fee_amount: "0.00", fee_bearer: "org",
              ...(adapterRefundInquiry === 3 ? { currency: "" } : {}),
            } }), { status: 200 });
          });
          const adapterBackedRefunds = new RefundService(pool, bachsGateway);
          const adapterBackedResult = await adapterBackedRefunds.reconcile(activeRequestId, 1);
          assert.equal(adapterBackedResult, true, "the provider inquiry ran and preserved the malformed payout as ambiguous evidence");
          assert.deepEqual(adapterCalls, ["/v1/accounts/me", "/v1/refunds/rf_payment_integration"],
            "the real adapter inquiry ran for the bound provider refund ID");
          assert.equal((await adapterBackedRefunds.get(activeRequestId) as { status: string }).status, "ambiguous",
            "a present invalid nonzero payout amount cannot be treated as a no-payout failure");
          assert.equal(await adapterBackedRefunds.reconcile(activeRequestId, 1), true);
          assert.deepEqual(adapterCalls, ["/v1/accounts/me", "/v1/refunds/rf_payment_integration", "/v1/accounts/me", "/v1/refunds/rf_payment_integration"]);
          assert.equal((await adapterBackedRefunds.get(activeRequestId) as { status: string }).status, "succeeded",
            "the documented currency-less Bachs refund response reconciles using the verified NGN charge evidence");
          await pool.query("update refund_requests set status='pending' where id=$1", [activeRequestId]);
          await pool.query("update refund_attempts set status='pending',reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=$1", [activeRequestId]);
          await adapterBackedRefunds.reconcile(activeRequestId, 1);
          assert.equal((await adapterBackedRefunds.get(activeRequestId) as { status: string }).status, "ambiguous",
            "an explicitly present invalid currency is not treated as an omitted currency");
          assert.deepEqual(adapterCalls.slice(4), ["/v1/accounts/me", "/v1/refunds/rf_payment_integration"]);

           const nullFailedPayout = new RefundService(pool, {
             ...bachsGateway,
             getMerchantIdentity: async () => ({ id: "acct_sandbox_test" }),
             getRefundStatus: async () => ({ providerRefundId: "rf_payment_integration", status: "failed" as const,
               chargeId: "ch_payment_integration", reference: acceptedIdentity?.reference, requestedAmount: "100.00",
               refundedAmount: null, refundedAmountPresent: true, amount: "100.00", currency: "NGN", feeAmount: "0.00", feeBearer: "org" }),
           } as never);
           await pool.query("update refund_requests set status='pending' where id=$1", [activeRequestId]);
           await pool.query("update refund_attempts set status='pending',reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=$1", [activeRequestId]);
           await nullFailedPayout.reconcile(activeRequestId, 1);
           const nullFailedResult = (await pool.query<{ status: string; failure_code: string | null; dispatch_fee_bearer: string | null }>(
             "select rr.status,ra.failure_code,ra.dispatch_fee_bearer from refund_requests rr join refund_attempts ra on ra.refund_request_id=rr.id where rr.id=$1", [activeRequestId])).rows[0]!;
           assert.equal(nullFailedResult.status, "failed",
             `an explicit null refunded_amount means no payout, like an omitted field: ${JSON.stringify(nullFailedResult)}`);

           const boundRefundIdMismatch = new RefundService(pool, {
             ...bachsGateway,
             getMerchantIdentity: async () => ({ id: "acct_sandbox_test" }),
             getRefundStatus: async () => ({ providerRefundId: "rf_contradictory_id", status: "succeeded" as const,
               chargeId: "ch_payment_integration", reference: acceptedIdentity?.reference, requestedAmount: "100.00",
               refundedAmount: "100.00", amount: "100.00", currency: "NGN", feeAmount: "0.00", feeBearer: "org" }),
           } as never);
           await pool.query("update refund_requests set status='pending' where id=$1", [activeRequestId]);
           await pool.query("update refund_attempts set status='pending',reconcile_lease_token=null,reconcile_lease_until=null where refund_request_id=$1", [activeRequestId]);
           await boundRefundIdMismatch.reconcile(activeRequestId, 1);
           const preservedRefundId = (await pool.query<{ status: string; provider_refund_id: string | null; failure_code: string | null }>(
             "select rr.status,ra.provider_refund_id,ra.failure_code from refund_requests rr join refund_attempts ra on ra.refund_request_id=rr.id where rr.id=$1",
             [activeRequestId])).rows[0]!;
           assert.deepEqual(preservedRefundId, { status: "ambiguous", provider_refund_id: "rf_payment_integration", failure_code: "provider_refund_mismatch" },
             "a status inquiry cannot replace a bound Bachs refund ID with a contradictory ID");
           await pool.query("update refund_requests set status='failed' where id=$1", [activeRequestId]);
           await pool.query("update refund_attempts set status='failed' where refund_request_id=$1", [activeRequestId]);

           let malformedRefundReference: string | undefined;
           const malformedFeeBearer = "x".repeat(33);
           const malformedProviderAmounts = new RefundService(pool, {
             ...gateway,
             getMerchantIdentity: async () => ({ id: "acct_sandbox_test" }),
             getPayment: async (chargeId: string) => gateway.getPayment(chargeId),
             getCheckoutSession: async (checkoutId: string) => gateway.getCheckoutSession(checkoutId),
             initiateRefund: async (refundInput: { chargeId: string; reference: string }) => {
               malformedRefundReference = refundInput.reference;
               return { providerRefundId: "rf_malformed_amounts", status: "pending" as const, chargeId: refundInput.chargeId, reference: refundInput.reference,
                 requestedAmount: "invalid", refundedAmount: "NaN", amount: "invalid", currency: "NGN", feeAmount: "not-money", feeBearer: malformedFeeBearer };
             },
             getRefundStatus: async () => ({ providerRefundId: "rf_malformed_amounts", status: "pending" as const,
               chargeId: "ch_payment_integration", reference: malformedRefundReference, requestedAmount: "invalid", refundedAmount: "NaN",
               amount: "invalid", currency: "NGN", feeAmount: "not-money", feeBearer: malformedFeeBearer }),
           } as never);
           const malformedAmountsResult = await malformedProviderAmounts.create({ ...input, idempotencyKey: `refund-malformed-${randomUUID()}`, retryOfRefundId: activeRequestId });
           assert.equal((malformedAmountsResult as { status: string }).status, "ambiguous",
             `malformed provider money remains ambiguous instead of failing the database transaction: ${JSON.stringify(malformedAmountsResult)}`);
           const malformedStored = (await pool.query<{ status: string; requested_amount: string; provider_amount: string | null; refunded_amount: string | null; provider_fee_amount: string | null; provider_fee_bearer: string | null }>(
             `select rr.status,ra.requested_amount,ra.provider_amount,ra.refunded_amount,ra.provider_fee_amount,ra.provider_fee_bearer from refund_requests rr
              join refund_attempts ra on ra.refund_request_id=rr.id where rr.id=$1`, [(malformedAmountsResult as { id: string }).id])).rows[0]!;
           assert.deepEqual(malformedStored, { status: "ambiguous", requested_amount: "100.00", provider_amount: "100.00", refunded_amount: null,
             provider_fee_amount: null, provider_fee_bearer: null },
             "malformed acknowledgment and inquiry amounts or fee bearers never enter constrained provider fields");
           const malformedEvidence = (await pool.query<{ details: { requestedAmount?: string; refundedAmount?: string; feeAmount?: string; feeBearer?: string } }>(
             "select details from refund_events where refund_request_id=$1 and event_type='provider.refund_ambiguous' order by recorded_at desc limit 1",
             [(malformedAmountsResult as { id: string }).id])).rows[0]!.details;
           assert.deepEqual({ requestedAmount: malformedEvidence.requestedAmount, refundedAmount: malformedEvidence.refundedAmount,
             feeAmount: malformedEvidence.feeAmount, feeBearer: malformedEvidence.feeBearer },
             { requestedAmount: "invalid", refundedAmount: "NaN", feeAmount: "not-money", feeBearer: malformedFeeBearer },
             "raw malformed amounts and fee bearer remain available in the append-only diagnostic evidence");
          await pool.query("update refund_requests set status='failed' where id=$1", [(malformedAmountsResult as { id: string }).id]);
          await pool.query("update refund_attempts set status='failed' where refund_request_id=$1", [(malformedAmountsResult as { id: string }).id]);

          const insufficientBalanceRequest = new RefundService(pool, new BachsPaymentGateway({
            apiKey: "sandbox-test-key", environment: "sandbox",
          }, async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/v1/accounts/me") return new Response(JSON.stringify({ account: { id: "acct_sandbox_test" } }), { status: 200 });
            if (url.pathname === "/v1/payments/ch_payment_integration") return new Response(JSON.stringify({
              payment_id: "ch_payment_integration", checkout_id: "chk_payment_integration", status: "SUCCEEDED", is_refundable: true,
              amount: "102.00", amount_paid: "102.00", currency: "NGN", payment_method: "NGN_CARD",
              fees: { amount: "2.00", currency: "NGN" }, merchant_bears_cost: false, fee_paid_by: "customer",
            }), { status: 200 });
            if (url.pathname === "/v1/checkout-sessions/chk_payment_integration") return new Response(JSON.stringify({
              checkout_id: "chk_payment_integration", status: "COMPLETED", payment_status: "SUCCEEDED", amount: "100.00", currency: "NGN",
              reference: payableReference, charge_id: "ch_payment_integration", charge: { status: "SUCCEEDED", amount: "102.00", currency: "NGN" },
            }), { status: 200 });
            if (url.pathname === "/v1/refunds" && init?.method === "POST") return new Response(JSON.stringify({ error_code: "INSUFFICIENT_BALANCE" }), { status: 400 });
            throw new Error(`Unexpected Bachs request: ${url.pathname}`);
          }));
          await pool.query("update refund_requests set status='failed' where id=$1", [activeRequestId]);
          await pool.query("update refund_attempts set status='failed' where refund_request_id=$1", [activeRequestId]);
          const insufficientBalanceKey = `refund-insufficient-balance-${randomUUID()}`;
          const insufficientBalanceResult = await insufficientBalanceRequest.create({ ...input, idempotencyKey: insufficientBalanceKey,
            retryOfRefundId: String((malformedAmountsResult as { id: string }).id) });
          assert.equal((insufficientBalanceResult as { status: string }).status, "failed",
            "a provider 400 INSUFFICIENT_BALANCE response marks the service request failed");
          assert.equal((insufficientBalanceResult as { failureCode: string }).failureCode, "bachs_insufficient_balance");
          const failedRetryId = String((insufficientBalanceResult as { id: string }).id);
          assert.equal((insufficientBalanceResult as { canRetry: boolean }).canRetry, true,
            "a terminal, no-payout failure exposes a backend-owned retry capability");
          await assert.rejects(() => insufficientBalanceRequest.create({ ...input, idempotencyKey: `refund-retry-unbound-${randomUUID()}` }),
            (error: unknown) => statusCode(error) === 409, "a failed request cannot be retried without its reviewed predecessor ID");

          let retriedRefundCalls = 0;
          let acceptedRetryReference: string | undefined;
          let activeProviderRefundId: string | undefined;
          const retryAfterInsufficientBalance = new RefundService(pool, new BachsPaymentGateway({
            apiKey: "sandbox-test-key", environment: "sandbox",
          }, async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === "/v1/accounts/me") return new Response(JSON.stringify({ account: { id: "acct_sandbox_test" } }), { status: 200 });
            if (url.pathname === "/v1/payments/ch_payment_integration") return new Response(JSON.stringify({
              payment_id: "ch_payment_integration", checkout_id: "chk_payment_integration", status: "SUCCEEDED", is_refundable: true,
              amount: "102.00", amount_paid: "102.00", currency: "NGN", payment_method: "NGN_CARD",
              fees: { amount: "2.00", currency: "NGN" }, merchant_bears_cost: false, fee_paid_by: "customer",
            }), { status: 200 });
            if (url.pathname === "/v1/checkout-sessions/chk_payment_integration") return new Response(JSON.stringify({
              checkout_id: "chk_payment_integration", status: "COMPLETED", payment_status: "SUCCEEDED", amount: "100.00", currency: "NGN",
              reference: payableReference, charge_id: "ch_payment_integration", charge: { status: "SUCCEEDED", amount: "102.00", currency: "NGN" },
            }), { status: 200 });
            if (url.pathname === "/v1/refunds" && init?.method === "POST") {
              retriedRefundCalls += 1;
              activeProviderRefundId = `rf_after_insufficient_balance_${retriedRefundCalls}`;
              const body = JSON.parse(String(init.body)) as { reference: string };
              acceptedRetryReference = body.reference;
              return new Response(JSON.stringify({ refund_id: activeProviderRefundId, charge_id: "ch_payment_integration",
                reference: body.reference, status: "processing", requested_amount: "100.00", refunded_amount: "0.00", refund_fee_amount: "0.00", fee_bearer: "org" }), { status: 201 });
            }
            if (url.pathname === `/v1/refunds/${activeProviderRefundId}`) return new Response(JSON.stringify({ refund_id: activeProviderRefundId,
              charge_id: "ch_payment_integration", reference: acceptedRetryReference, status: "processing", requested_amount: "100.00",
              refunded_amount: "0.00", refund_fee_amount: "0.00", fee_bearer: "org" }), { status: 200 });
            throw new Error(`Unexpected Bachs request: ${url.pathname}`);
          }));
          const firstAllowedRetry = { ...input, retryOfRefundId: failedRetryId, idempotencyKey: `refund-retry-after-insufficient-balance-${randomUUID()}` };
          const competingRetry = { ...firstAllowedRetry, idempotencyKey: `refund-competing-retry-${randomUUID()}` };
          const concurrentRetries = await Promise.allSettled([
            retryAfterInsufficientBalance.create(firstAllowedRetry),
            retryAfterInsufficientBalance.create(competingRetry),
          ]);
          const successfulRetries = concurrentRetries.filter((result) => result.status === "fulfilled");
          const rejectedRetries = concurrentRetries.filter((result) => result.status === "rejected");
          assert.equal(successfulRetries.length, 1, "concurrent retries of one failed request create only one replacement intent");
          assert.equal(rejectedRetries.length, 1, "a stale competing retry is rejected under the payment row lock");
          assert.equal(retriedRefundCalls, 1, "only the winning retry reaches the Bachs refund endpoint");
          const firstRetryResult = successfulRetries[0]!.status === "fulfilled" ? successfulRetries[0]!.value as { id: string; status: string; canRetry: boolean } : null;
          assert.equal(firstRetryResult?.status, "pending");
          assert.equal(firstRetryResult?.canRetry, false, "pending retries cannot be replaced with a new intent");
          await assert.rejects(() => retryAfterInsufficientBalance.create({ ...input, retryOfRefundId: failedRetryId,
            idempotencyKey: `refund-retry-while-pending-${randomUUID()}` }), (error: unknown) => statusCode(error) === 409,
          "a failed predecessor no longer authorizes another retry once a replacement is pending");
          await pool.query("update refund_requests set status='cancelled' where id=$1", [firstRetryResult!.id]);
          await pool.query("update refund_attempts set status='failed' where refund_request_id=$1", [firstRetryResult!.id]);
          const cancelledReview = (await retryAfterInsufficientBalance.listReviewPayments()).data.find((payment) => payment.paymentAttemptId === paymentAttemptId);
          assert.equal(cancelledReview?.canRetry, true, "a terminal cancelled request exposes the backend retry capability");
          const cancelledRetryResult = await retryAfterInsufficientBalance.create({ ...input, retryOfRefundId: firstRetryResult!.id,
            idempotencyKey: `refund-retry-after-cancelled-${randomUUID()}` });
          assert.equal((cancelledRetryResult as { status: string }).status, "pending",
            "a new refund request is accepted after an explicitly bound terminal cancellation");
          assert.equal(retriedRefundCalls, 2, "the explicitly confirmed cancelled retry reaches Bachs once");
          t.after(() => { releaseProviderCall(); });
        });

        const expiryRaceFixture = await makeFixture(`expiry-race-${randomUUID().slice(0, 8)}`, [5]);
        const expiryRaceOrder = await commerce.checkout(`payment-expiry-race-${randomUUID()}`, { ...payload, items: [{ variantId: expiryRaceFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(expiryRaceOrder.replay, false);
        if (expiryRaceOrder.replay) assert.fail("expiry race fixture must create a new order");
        const expiryRaceReference = String(expiryRaceOrder.data.orderReference);
        const expiryRaceSessionId = "chk_expiry_race";
        let snapshotRequested!: () => void;
        let returnStaleSnapshot!: () => void;
        const staleSnapshotRequested = new Promise<void>((resolve) => { snapshotRequested = resolve; });
        const staleSnapshotGate = new Promise<void>((resolve) => { returnStaleSnapshot = resolve; });
        let useStaleSnapshot = true;
        const expiryRaceGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: expiryRaceSessionId, checkoutUrl: "https://sandbox-checkout.bachs.io/expiry-race",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => {
            if (useStaleSnapshot) {
              snapshotRequested();
              await staleSnapshotGate;
              return { checkoutId: expiryRaceSessionId, status: "expired", paymentStatus: "expired",
                amount: "100.00", currency: "NGN", reference: expiryRaceReference };
            }
            return { checkoutId: expiryRaceSessionId, status: "completed", paymentStatus: "succeeded",
              amount: "100.00", currency: "NGN", reference: expiryRaceReference, chargeId: "ch_expiry_race",
              chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" };
          },
          getPayment: async () => ({ paymentId: "ch_expiry_race", checkoutId: expiryRaceSessionId, status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: null }),
          normalizePaymentEvent: () => ({ eventId: "evt_expiry_race", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: expiryRaceSessionId, chargeId: "ch_expiry_race", orderReference: expiryRaceReference,
            amount: "100.00", currency: "NGN" }),
        };
        const expiryRacePayments = new PaymentService(database, inventory, expiryRaceGateway as never);
        await expiryRacePayments.initiate(expiryRaceReference, String(expiryRaceOrder.data.paymentInitiationToken));
        const staleExpiryScan = expiryRacePayments.reconcilePending(1);
        await staleSnapshotRequested;
        const expiryRaceEvent = Buffer.from(JSON.stringify({ id: "evt_expiry_race", type: "collection.succeeded", data: {
          checkout_id: expiryRaceSessionId, payment_id: "ch_expiry_race", reference: expiryRaceReference, amount: "100.00", currency: "NGN",
        } }));
        await expiryRacePayments.receiveWebhook(expiryRaceEvent, "signed-test-value", undefined);
        returnStaleSnapshot();
        const staleExpiryResult = await staleExpiryScan;
        assert.equal(staleExpiryResult.closed, 0, "a success event received during stale expiry inquiry prevents stock release");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [expiryRaceFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "the late success hint retains the active reservation until authoritative payment inquiry");
        assert.notEqual((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_expiry_race'")).rows[0]!.processing_status,
          "processed", "the stale expiry response must not acknowledge a newer success event");
        useStaleSnapshot = false;
        const expiryRaceSettlement = await expiryRacePayments.reconcilePending(1);
        assert.equal(expiryRaceSettlement.succeeded, 1);
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [expiryRaceReference])).rows[0]!.order_status, "paid");

        const chargeExpiryFixture = await makeFixture(`charge-expiry-${randomUUID().slice(0, 8)}`, [5]);
        const chargeExpiryOrder = await commerce.checkout(`payment-charge-expiry-${randomUUID()}`, { ...payload, items: [{ variantId: chargeExpiryFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(chargeExpiryOrder.replay, false);
        if (chargeExpiryOrder.replay) assert.fail("charge expiry fixture must create a new order");
        const chargeExpiryReference = String(chargeExpiryOrder.data.orderReference);
        const chargeExpirySession = "chk_charge_expiry";
        let chargeExpiryState: "open" | "expired" = "open";
        const chargeExpiryGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: chargeExpirySession, checkoutUrl: "https://sandbox-checkout.bachs.io/charge-expiry",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: chargeExpirySession, status: chargeExpiryState, paymentStatus: "failed",
            amount: "100.00", currency: "NGN", reference: chargeExpiryReference, chargeId: "ch_zero_collected",
            chargeStatus: "failed", chargeAmount: "0.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_zero_collected", checkoutId: chargeExpirySession, status: "failed", refundable: false,
            amount: "100.00", amountPaid: "0.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "0.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
        };
        const chargeExpiryPayments = new PaymentService(database, inventory, chargeExpiryGateway as never);
        await chargeExpiryPayments.initiate(chargeExpiryReference, String(chargeExpiryOrder.data.paymentInitiationToken));
        const failedCollectionOpen = await chargeExpiryPayments.reconcilePending(1);
        assert.equal(failedCollectionOpen.closed, 0, "an individual failed collection cannot release stock while checkout remains open");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [chargeExpiryFixture.variantIds[0]])).rows[0]!.reserved), 4);
        chargeExpiryState = "expired";
        const failedCollectionExpired = await chargeExpiryPayments.reconcilePending(1);
        assert.equal(failedCollectionExpired.closed, 1, "a terminal checkout plus a verified zero-paid charge releases stock");
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [chargeExpiryFixture.variantIds[0]])).rows[0]!.reserved), 0);
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [chargeExpiryReference])).rows[0]!.order_status, "cancelled");

        const contradictoryExpiryFixture = await makeFixture(`contradictory-expiry-${randomUUID().slice(0, 8)}`, [5]);
        const contradictoryExpiryOrder = await commerce.checkout(`payment-contradictory-expiry-${randomUUID()}`, { ...payload, items: [{ variantId: contradictoryExpiryFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(contradictoryExpiryOrder.replay, false);
        if (contradictoryExpiryOrder.replay) assert.fail("contradictory expiry fixture must create a new order");
        const contradictoryExpiryReference = String(contradictoryExpiryOrder.data.orderReference);
        const contradictoryExpirySession = "chk_contradictory_expiry";
        const contradictoryExpiryPayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: contradictoryExpirySession, checkoutUrl: "https://sandbox-checkout.bachs.io/contradictory-expiry",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: contradictoryExpirySession, status: "expired", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: contradictoryExpiryReference, chargeId: "ch_contradictory_expiry",
            chargeStatus: "failed", chargeAmount: "0.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_contradictory_expiry", checkoutId: contradictoryExpirySession, status: "failed", refundable: false,
            amount: "100.00", amountPaid: "0.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "0.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
        } as never);
        await contradictoryExpiryPayments.initiate(contradictoryExpiryReference, String(contradictoryExpiryOrder.data.paymentInitiationToken));
        const contradictoryExpiryResult = await contradictoryExpiryPayments.reconcilePending(1);
        assert.equal(contradictoryExpiryResult.closed, 0, "a successful checkout snapshot contradicts a zero-paid failed charge and cannot release stock");
        assert.ok(contradictoryExpiryResult.held >= 1);
        const contradictoryExpiryState = (await pool.query(`select o.order_status,pa.status,vs.reserved from orders o
          join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
          join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [contradictoryExpiryReference])).rows[0]!;
        assert.deepEqual(contradictoryExpiryState, { order_status: "on_hold", status: "on_hold", reserved: 4 });

        const mismatchFixture = await makeFixture(`payment-mismatch-${randomUUID().slice(0, 8)}`, [5]);
        const mismatchOrder = await commerce.checkout(`payment-mismatch-${randomUUID()}`, { ...payload, items: [{ variantId: mismatchFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(mismatchOrder.replay, false);
        if (mismatchOrder.replay) assert.fail("mismatched payment fixture must create a new order");
        const mismatchReference = String(mismatchOrder.data.orderReference);
        const mismatchSession = "chk_payment_mismatch";
        const mismatchGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: mismatchSession, checkoutUrl: "https://sandbox-checkout.bachs.io/payment-mismatch",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: mismatchSession, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: mismatchReference, chargeId: "ch_amount_mismatch",
            chargeStatus: "succeeded", chargeAmount: "103.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_amount_mismatch", checkoutId: mismatchSession, status: "succeeded", refundable: false,
            amount: "102.00", amountPaid: "103.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "3.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
        };
        const mismatchPayments = new PaymentService(database, inventory, mismatchGateway as never);
        await mismatchPayments.initiate(mismatchReference, String(mismatchOrder.data.paymentInitiationToken));
        const mismatchResult = await mismatchPayments.reconcilePending(1);
        assert.equal(mismatchResult.held, 1);
        assert.equal(mismatchResult.succeeded, 0);
        const mismatchEvidence = (await pool.query("select o.order_status,pa.status,pa.provider_reference,pa.provider_amount,pa.provider_amount_paid,pa.provider_currency,pa.provider_fee_amount,pa.provider_fee_paid_by,pa.provider_payment_method,pa.provider_is_refundable,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1", [mismatchReference])).rows[0]!;
        assert.deepEqual(mismatchEvidence, { order_status: "on_hold", status: "on_hold", provider_reference: "ch_amount_mismatch",
          provider_amount: "100.00", provider_amount_paid: "103.00", provider_currency: "NGN", provider_fee_amount: "3.00",
          provider_fee_paid_by: "customer", provider_payment_method: "NGN_CARD", provider_is_refundable: false, reserved: 4 });

        const wrongCurrencyFixture = await makeFixture(`payment-currency-${randomUUID().slice(0, 8)}`, [5]);
        const wrongCurrencyOrder = await commerce.checkout(`payment-currency-${randomUUID()}`, { ...payload, items: [{ variantId: wrongCurrencyFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(wrongCurrencyOrder.replay, false);
        if (wrongCurrencyOrder.replay) assert.fail("wrong-currency payment fixture must create a new order");
        const wrongCurrencyReference = String(wrongCurrencyOrder.data.orderReference);
        const wrongCurrencySession = "chk_payment_wrong_currency";
        const wrongCurrencyPayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: wrongCurrencySession, checkoutUrl: "https://sandbox-checkout.bachs.io/wrong-currency",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: wrongCurrencySession, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: wrongCurrencyReference, chargeId: "ch_wrong_currency",
            chargeStatus: "succeeded", chargeAmount: "103.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_wrong_currency", checkoutId: wrongCurrencySession, status: "succeeded", refundable: true,
            amount: "100.00", amountPaid: "103.00", currency: "USD", paymentMethod: "NGN_CARD", feeAmount: "3.00", feeCurrency: "USD",
            merchantBearsCost: false, feePaidBy: "customer" }),
        } as never);
        await wrongCurrencyPayments.initiate(wrongCurrencyReference, String(wrongCurrencyOrder.data.paymentInitiationToken));
        assert.equal((await wrongCurrencyPayments.reconcilePending(1)).held, 1);
        const wrongCurrencyEvidence = (await pool.query(`select o.order_status,pa.status,pa.provider_reference,pa.provider_currency,
            pa.provider_amount_paid,pa.confirmed_at is not null as captured,vs.reserved
          from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
          join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [wrongCurrencyReference])).rows[0]!;
        assert.deepEqual(wrongCurrencyEvidence, { order_status: "on_hold", status: "on_hold", provider_reference: "ch_wrong_currency",
          provider_currency: "NGN", provider_amount_paid: null, captured: true, reserved: 4 });
        const wrongCurrencyEvent = (await pool.query<{ details: Record<string, unknown> }>(
          "select details from payment_events where payment_attempt_id=(select pa.id from payment_attempts pa join orders o on o.id=pa.order_id where o.order_reference=$1) and event_type='provider_payment_mismatch'",
          [wrongCurrencyReference])).rows[0]!.details;
        assert.equal(wrongCurrencyEvent.currency, "USD", "unexpected currency remains available in audit evidence without corrupting the NGN accounting tuple");
        assert.equal(wrongCurrencyEvent.amountPaid, "103.00");

        const evolvingChargeFixture = await makeFixture(`evolving-charge-${randomUUID().slice(0, 8)}`, [5]);
        const evolvingChargeOrder = await commerce.checkout(`payment-evolving-charge-${randomUUID()}`, { ...payload, items: [{ variantId: evolvingChargeFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(evolvingChargeOrder.replay, false);
        if (evolvingChargeOrder.replay) assert.fail("evolving charge fixture must create a new order");
        const evolvingChargeReference = String(evolvingChargeOrder.data.orderReference);
        const evolvingChargeSession = "chk_evolving_charge";
        let evolvingChargeStatus: "processing" | "succeeded" = "processing";
        const evolvingChargePayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: evolvingChargeSession, checkoutUrl: "https://sandbox-checkout.bachs.io/evolving-charge",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: evolvingChargeSession, status: evolvingChargeStatus === "succeeded" ? "completed" : "open",
            paymentStatus: evolvingChargeStatus, amount: "100.00", currency: "NGN", reference: evolvingChargeReference,
            chargeId: "ch_evolving_charge", chargeStatus: evolvingChargeStatus,
            chargeAmount: evolvingChargeStatus === "succeeded" ? "102.00" : "0.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_evolving_charge", checkoutId: evolvingChargeSession, status: evolvingChargeStatus, refundable: true,
            amount: "102.00", amountPaid: evolvingChargeStatus === "succeeded" ? "102.00" : "0.00", currency: "NGN",
            paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN", merchantBearsCost: false, feePaidBy: "customer" }),
          normalizePaymentEvent: () => ({ eventId: "evt_evolving_charge_succeeded", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: evolvingChargeSession, chargeId: "ch_evolving_charge", orderReference: evolvingChargeReference,
            amount: "100.00", currency: "NGN" }),
        } as never);
        await evolvingChargePayments.initiate(evolvingChargeReference, String(evolvingChargeOrder.data.paymentInitiationToken));
        assert.equal((await evolvingChargePayments.reconcilePending(1)).held, 1, "an unconfirmed charge is held while inquiry is still processing");
        const pendingCharge = (await pool.query("select status,provider_reference,confirmed_at from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1", [evolvingChargeReference])).rows[0]!;
        assert.equal(pendingCharge.status, "on_hold");
        assert.equal(pendingCharge.provider_reference, "ch_evolving_charge");
        assert.equal(pendingCharge.confirmed_at, null, "processing status is not evidence of captured funds");
        evolvingChargeStatus = "succeeded";
        const evolvingChargeEvent = Buffer.from(JSON.stringify({ id: "evt_evolving_charge_succeeded", type: "collection.succeeded", data: {
          checkout_id: evolvingChargeSession, payment_id: "ch_evolving_charge", reference: evolvingChargeReference, amount: "100.00", currency: "NGN",
        } }));
        await evolvingChargePayments.receiveWebhook(evolvingChargeEvent, "signed-test-value", undefined);
        const evolvingSettlement = await evolvingChargePayments.reconcilePending(1);
        assert.equal(evolvingSettlement.succeeded, 1, "a later signed success event keeps the unresolved charge eligible for settlement");
        const evolvingSettled = (await pool.query(`select o.order_status,pa.status,sr.status as reservation_status,vs.on_hand,vs.reserved
          from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
          join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [evolvingChargeReference])).rows[0]!;
        assert.deepEqual(evolvingSettled, { order_status: "paid", status: "succeeded", reservation_status: "consumed", on_hand: 1, reserved: 0 });

        const retryRecoveryFixture = await makeFixture(`retry-recovery-${randomUUID().slice(0, 8)}`, [5]);
        const retryRecoveryOrder = await commerce.checkout(`payment-retry-recovery-${randomUUID()}`, { ...payload, items: [{ variantId: retryRecoveryFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(retryRecoveryOrder.replay, false);
        if (retryRecoveryOrder.replay) assert.fail("retry recovery fixture must create a new order");
        const retryRecoveryReference = String(retryRecoveryOrder.data.orderReference);
        const retryRecoveryInputs: unknown[] = [];
        let allowRetryRecoverySession = false;
        let retryRecoveryCheckoutStatus: "open" | "expired" = "open";
        const retryRecoveryGateway = {
          ...gateway,
          initiateCheckout: async (input: unknown) => {
            retryRecoveryInputs.push(input);
            if (!allowRetryRecoverySession) throw new ProviderError("Bachs", "ambiguous", true);
            return { providerSessionId: "chk_retry_recovered", checkoutUrl: "https://sandbox-checkout.bachs.io/recovered",
              expiresAt: new Date(Date.now() + 60_000), status: "open" };
          },
          getCheckoutSession: async (checkoutId: string) => ({ checkoutId, status: retryRecoveryCheckoutStatus, paymentStatus: retryRecoveryCheckoutStatus === "expired" ? "expired" : "none",
            amount: "100.00", currency: "NGN", reference: retryRecoveryReference }),
        };
        const retryRecoveryPayments = new PaymentService(database, inventory, retryRecoveryGateway as never);
        await assert.rejects(retryRecoveryPayments.initiate(retryRecoveryReference, String(retryRecoveryOrder.data.paymentInitiationToken)),
          (error: unknown) => statusCode(error) === 503);
        await pool.query(`update payment_attempts set reconcile_lease_token=$2,
            reconcile_lease_until=clock_timestamp()-interval '1 second'
          where order_id=(select id from orders where order_reference=$1)`, [retryRecoveryReference, randomUUID()]);
        allowRetryRecoverySession = true;
        const recoveredSession = await retryRecoveryPayments.retryVerifiedNoEffect(retryRecoveryReference, "reqlog_no_effect_01");
        assert.deepEqual(recoveredSession, { providerSessionId: "chk_retry_recovered" });
        assert.equal(retryRecoveryInputs.length, 2);
        assert.deepEqual(retryRecoveryInputs[0], retryRecoveryInputs[1], "manual recovery repeats the exact original request and idempotency identity");
        const retryPersisted = (await pool.query("select provider_session_id,status from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1", [retryRecoveryReference])).rows[0]!;
        assert.deepEqual(retryPersisted, { provider_session_id: "chk_retry_recovered", status: "pending" });
        retryRecoveryCheckoutStatus = "expired";
        assert.ok((await retryRecoveryPayments.reconcilePending()).closed >= 1, "the recovered retry can be conclusively expired and released");

        const verifiedNoneFixture = await makeFixture(`verified-none-${randomUUID().slice(0, 8)}`, [5]);
        const verifiedNoneOrder = await commerce.checkout(`payment-verified-none-${randomUUID()}`, { ...payload, items: [{ variantId: verifiedNoneFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(verifiedNoneOrder.replay, false);
        if (verifiedNoneOrder.replay) assert.fail("verified no-session fixture must create a new order");
        const verifiedNoneReference = String(verifiedNoneOrder.data.orderReference);
        const lateNoSessionId = "chk_late_after_no_session";
        const verifiedNonePayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => { throw new ProviderError("Bachs", "ambiguous", true); },
          getCheckoutSession: async () => ({ checkoutId: lateNoSessionId, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: verifiedNoneReference, chargeId: "ch_late_after_no_session",
            chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_late_after_no_session", checkoutId: lateNoSessionId, status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }),
          normalizePaymentEvent: () => ({ eventId: "evt_late_after_no_session", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: lateNoSessionId, chargeId: "ch_late_after_no_session", orderReference: verifiedNoneReference,
            amount: "100.00", currency: "NGN" }),
        } as never);
        await assert.rejects(verifiedNonePayments.initiate(verifiedNoneReference, String(verifiedNoneOrder.data.paymentInitiationToken)),
          (error: unknown) => statusCode(error) === 503);
        assert.deepEqual(await verifiedNonePayments.resolveVerifiedNoSession(verifiedNoneReference, "reqlog_no_session_02"), { closed: true });
        const verifiedNoneState = (await pool.query("select o.order_status,pa.status,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1", [verifiedNoneReference])).rows[0]!;
        assert.deepEqual(verifiedNoneState, { order_status: "cancelled", status: "failed", reserved: 0 });
        assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action='payments.no_session_operator_confirmed' and details->>'evidenceRef'='reqlog_no_session_02'")).rows[0]!.count), 1);

        const staleDispatchFixture = await makeFixture(`stale-dispatch-${randomUUID().slice(0, 8)}`, [5]);
        const staleDispatchOrder = await commerce.checkout(`payment-stale-dispatch-${randomUUID()}`, { ...payload, items: [{ variantId: staleDispatchFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(staleDispatchOrder.replay, false);
        if (staleDispatchOrder.replay) assert.fail("stale dispatch fixture must create a new order");
        const staleDispatchReference = String(staleDispatchOrder.data.orderReference);
        let signalDispatchStarted!: () => void;
        let returnProviderSession!: (checkout: { providerSessionId: string; checkoutUrl: string; expiresAt: Date; status: "open" }) => void;
        const dispatchStarted = new Promise<void>((resolveDispatch) => { signalDispatchStarted = resolveDispatch; });
        const providerResponse = new Promise<{ providerSessionId: string; checkoutUrl: string; expiresAt: Date; status: "open" }>((resolveProvider) => {
          returnProviderSession = resolveProvider;
        });
        const staleDispatchPayments = new PaymentService(database, inventory, {
          ...gateway,
          initiateCheckout: async () => { signalDispatchStarted(); return providerResponse; },
        } as never);
        const staleDispatchPromise = staleDispatchPayments.initiate(staleDispatchReference, String(staleDispatchOrder.data.paymentInitiationToken));
        await dispatchStarted;
        await pool.query(`update payment_attempts set reconcile_lease_until=clock_timestamp()-interval '1 second'
          where order_id=(select id from orders where order_reference=$1)`, [staleDispatchReference]);
        assert.deepEqual(await staleDispatchPayments.resolveVerifiedNoSession(staleDispatchReference, "reqlog_stale_dispatch_01"), { closed: true });
        returnProviderSession({ providerSessionId: "chk_stale_dispatch_arrived", checkoutUrl: "https://sandbox-checkout.bachs.io/stale-dispatch",
          expiresAt: new Date(Date.now() + 60_000), status: "open" });
        await assert.rejects(staleDispatchPromise, (error: unknown) => statusCode(error) === 503,
          "a provider session returned after verified no-session closure must not be sent to the caller");
        const staleDispatchState = (await pool.query(`select o.order_status,pa.status,pa.provider_session_id,pa.confirmed_at,
            sr.status as reservation_status,vs.on_hand,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id
            join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id
            where o.order_reference=$1`, [staleDispatchReference])).rows[0]!;
        assert.deepEqual(staleDispatchState, { order_status: "on_hold", status: "on_hold", provider_session_id: "chk_stale_dispatch_arrived",
          confirmed_at: null, reservation_status: "released", on_hand: 5, reserved: 0 });

        const lateNoSessionEvent = Buffer.from(JSON.stringify({ id: "evt_late_after_no_session", type: "collection.succeeded", data: {
          checkout_id: lateNoSessionId, payment_id: "ch_late_after_no_session", reference: verifiedNoneReference, amount: "100.00", currency: "NGN",
        } }));
        await verifiedNonePayments.receiveWebhook(lateNoSessionEvent, "signed-test-value", undefined);
        const lateNoSessionSettlement = await verifiedNonePayments.reconcilePending(1);
        assert.equal(lateNoSessionSettlement.held, 1, "late success after no-session closure is adopted for manual resolution");
        const lateNoSessionState = (await pool.query(`select o.order_status,pa.status,pa.provider_reference,sr.status as reservation_status,
            vs.on_hand,vs.reserved from orders o join payment_attempts pa on pa.order_id=o.id
            join stock_reservations sr on sr.order_id=o.id join variant_stock vs on vs.variant_id=sr.variant_id
            where o.order_reference=$1`, [verifiedNoneReference])).rows[0]!;
        assert.deepEqual(lateNoSessionState, { order_status: "on_hold", status: "on_hold", provider_reference: "ch_late_after_no_session",
          reservation_status: "released", on_hand: 5, reserved: 0 });

        const earlyFixture = await makeFixture(`early-webhook-${randomUUID().slice(0, 8)}`, [5]);
        const earlyOrder = await commerce.checkout(`payment-early-webhook-${randomUUID()}`, { ...payload, items: [{ variantId: earlyFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(earlyOrder.replay, false);
        if (earlyOrder.replay) assert.fail("new early-webhook order must return its token");
        const earlyReference = String(earlyOrder.data.orderReference);
        const earlySessionId = "chk_early_webhook";
        const earlyGateway = {
          ...gateway,
          initiateCheckout: async () => {
            const raw = Buffer.from(JSON.stringify({ id: "evt_early_webhook", type: "collection.succeeded", data: {
              checkout_id: earlySessionId, payment_id: "ch_early_webhook", reference: earlyReference, amount: "100.00", currency: "NGN",
            } }));
            await earlyPayments.receiveWebhook(raw, "signed-test-value", undefined);
            return { providerSessionId: earlySessionId, checkoutUrl: "https://sandbox-checkout.bachs.io/early-webhook",
              expiresAt: new Date(Date.now() + 60_000), status: "open" };
          },
          getCheckoutSession: async () => ({ checkoutId: earlySessionId, status: "completed", paymentStatus: "succeeded",
            amount: "100.00", currency: "NGN", reference: earlyReference, chargeId: "ch_early_webhook",
            chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" }),
          getPayment: async () => ({ paymentId: "ch_early_webhook", checkoutId: earlySessionId, status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: null }),
          normalizePaymentEvent: () => ({ eventId: "evt_early_webhook", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: earlySessionId, chargeId: "ch_early_webhook", orderReference: earlyReference, amount: "100.00", currency: "NGN" }),
        };
        const earlyPayments = new PaymentService(database, inventory, earlyGateway as never);
        await earlyPayments.initiate(earlyReference, String(earlyOrder.data.paymentInitiationToken));
        const linkedEarlyEvent = (await pool.query<{ paymentAttemptId: string | null; status: string }>(
          `select e.payment_attempt_id as "paymentAttemptId",e.processing_status as status
           from provider_webhook_events e where e.provider_event_id='evt_early_webhook'`)).rows[0]!;
        assert.ok(linkedEarlyEvent.paymentAttemptId, "a webhook received before checkout binding is associated after session creation");
        assert.equal(linkedEarlyEvent.status, "processing");
        const earlySettlement = await earlyPayments.reconcilePending();
        assert.ok(earlySettlement.succeeded >= 1);
        assert.equal(Number((await pool.query("select count(*)::int as count from provider_webhook_events where provider_event_id='evt_early_webhook' and processing_status='processed'")).rows[0]!.count), 1);

        const recoveringFixture = await makeFixture(`recover-held-${randomUUID().slice(0, 8)}`, [5]);
        const recoveringOrder = await commerce.checkout(`payment-recover-held-${randomUUID()}`, { ...payload, items: [{ variantId: recoveringFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(recoveringOrder.replay, false);
        if (recoveringOrder.replay) assert.fail("new held-recovery order must return its token");
        const recoveringReference = String(recoveringOrder.data.orderReference);
        let recoveringState: "underpaid" | "succeeded" = "underpaid";
        const recoveringGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: "chk_recover_held", checkoutUrl: "https://sandbox-checkout.bachs.io/recover-held",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: "chk_recover_held", status: recoveringState === "succeeded" ? "completed" : "open",
            paymentStatus: recoveringState, amount: "100.00", currency: "NGN", reference: recoveringReference,
            ...(recoveringState === "succeeded" ? { chargeId: "ch_recover_held", chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" } : {}) }),
          getPayment: async () => ({ paymentId: "ch_recover_held", checkoutId: "chk_recover_held", status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: null }),
        };
        const recoveringPayments = new PaymentService(database, inventory, recoveringGateway as never);
        await recoveringPayments.initiate(recoveringReference, String(recoveringOrder.data.paymentInitiationToken));
        assert.ok((await recoveringPayments.reconcilePending()).held >= 1);
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [recoveringReference])).rows[0]!.order_status, "on_hold");
        recoveringState = "succeeded";
        assert.ok((await recoveringPayments.reconcilePending()).succeeded >= 1,
          "a later exact success resolves an underpayment hold while its stock reservation remains active");
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [recoveringReference])).rows[0]!.order_status, "paid");
        const recovered = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus"
           from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           where o.order_reference=$1`, [recoveringReference])).rows[0]!;
        assert.deepEqual(recovered, { orderStatus: "paid", paymentStatus: "succeeded", reservationStatus: "consumed" });

        const expiringHeldFixture = await makeFixture(`expire-held-${randomUUID().slice(0, 8)}`, [5]);
        const expiringHeldOrder = await commerce.checkout(`payment-expire-held-${randomUUID()}`, { ...payload, items: [{ variantId: expiringHeldFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(expiringHeldOrder.replay, false);
        if (expiringHeldOrder.replay) assert.fail("new held-expiry order must return its token");
        const expiringHeldReference = String(expiringHeldOrder.data.orderReference);
        let expiringHeldState: "underpaid" | "expired" = "underpaid";
        const expiringHeldGateway = {
          ...gateway,
          initiateCheckout: async () => ({ providerSessionId: "chk_expire_held", checkoutUrl: "https://sandbox-checkout.bachs.io/expire-held",
            expiresAt: new Date(Date.now() + 60_000), status: "open" }),
          getCheckoutSession: async () => ({ checkoutId: "chk_expire_held", status: expiringHeldState === "expired" ? "expired" : "open",
            paymentStatus: expiringHeldState === "expired" ? "requires_payment_method" : "underpaid",
            amount: "100.00", currency: "NGN", reference: expiringHeldReference }),
          getPayment: async () => { throw new Error("an unpaid checkout must not query a charge"); },
        };
        const expiringHeldPayments = new PaymentService(database, inventory, expiringHeldGateway as never);
        await expiringHeldPayments.initiate(expiringHeldReference, String(expiringHeldOrder.data.paymentInitiationToken));
        assert.ok((await expiringHeldPayments.reconcilePending()).held >= 1);
        expiringHeldState = "expired";
        assert.ok((await expiringHeldPayments.reconcilePending()).closed >= 1,
          "a terminal no-funds checkout releases reservations and cancels a held order");
        const heldClosure = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",vs.reserved
           from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [expiringHeldReference])).rows[0]!;
        assert.deepEqual(heldClosure, { orderStatus: "cancelled", paymentStatus: "cancelled", reservationStatus: "released", reserved: 0 });

        const rejectedFixture = await makeFixture(`rejected-payment-${randomUUID().slice(0, 8)}`, [5]);
        const rejectedOrder = await commerce.checkout(`payment-rejected-${randomUUID()}`, { ...payload, items: [{ variantId: rejectedFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(rejectedOrder.replay, false);
        if (rejectedOrder.replay) assert.fail("new rejected payment order must return its token");
        const rejectedReference = String(rejectedOrder.data.orderReference);
        const rejectedToken = String(rejectedOrder.data.paymentInitiationToken);
        const rejectingGateway = {
          ...gateway,
          initiateCheckout: async () => { throw new ProviderError("Bachs", "permission", false); },
        };
        const rejectingPayments = new PaymentService(database, inventory, rejectingGateway as never);
        await assert.rejects(rejectingPayments.initiate(rejectedReference, rejectedToken), (error: unknown) => statusCode(error) === 503);
        const rejectedState = (await pool.query<{ orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number }>(
          `select o.order_status as "orderStatus",pa.status as "paymentStatus",sr.status as "reservationStatus",vs.reserved
           from orders o join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [rejectedReference])).rows[0]!;
        assert.deepEqual(rejectedState, { orderStatus: "cancelled", paymentStatus: "failed", reservationStatus: "released", reserved: 0 },
          "a conclusive provider permission rejection closes the order and releases its reservation");

        const fairFixture1 = await makeFixture(`fair-payment-a-${randomUUID().slice(0, 8)}`, [5]);
        const fairFixture2 = await makeFixture(`fair-payment-b-${randomUUID().slice(0, 8)}`, [5]);
        const fairOrder1 = await commerce.checkout(`payment-fair-a-${randomUUID()}`, { ...payload, items: [{ variantId: fairFixture1.variantIds[0]!, quantity: 4 }] });
        const fairOrder2 = await commerce.checkout(`payment-fair-b-${randomUUID()}`, { ...payload, items: [{ variantId: fairFixture2.variantIds[0]!, quantity: 4 }] });
        assert.equal(fairOrder1.replay, false);
        assert.equal(fairOrder2.replay, false);
        if (fairOrder1.replay || fairOrder2.replay) assert.fail("fairness fixtures must create new orders");
        const fairReference1 = String(fairOrder1.data.orderReference);
        const fairReference2 = String(fairOrder2.data.orderReference);
        const fairSession1 = `chk_fair_${fairReference1}`;
        const fairSession2 = `chk_fair_${fairReference2}`;
        const fairGateway = {
          ...gateway,
          initiateCheckout: async (input: { orderReference: string }) => {
            const providerSessionId = `chk_fair_${input.orderReference}`;
            return { providerSessionId, checkoutUrl: `https://sandbox-checkout.bachs.io/${providerSessionId}`,
              expiresAt: new Date(Date.now() + 60_000), status: "open" };
          },
          getCheckoutSession: async (checkoutId: string) => {
            const isPaid = checkoutId === fairSession2;
            return { checkoutId, status: isPaid ? "completed" : "open", paymentStatus: isPaid ? "succeeded" : "open",
              amount: "100.00", currency: "NGN", reference: isPaid ? fairReference2 : fairReference1,
              ...(isPaid ? { chargeId: "ch_fair_second", chargeStatus: "succeeded", chargeAmount: "100.00", chargeCurrency: "NGN" } : {}) };
          },
          getPayment: async () => ({ paymentId: "ch_fair_second", checkoutId: fairSession2, status: "succeeded", refundable: true,
            amount: "100.00", amountPaid: "100.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "merchant" }),
        };
        const fairPayments = new PaymentService(database, inventory, fairGateway as never);
        await fairPayments.initiate(fairReference1, String(fairOrder1.data.paymentInitiationToken));
        await fairPayments.initiate(fairReference2, String(fairOrder2.data.paymentInitiationToken));
        await pool.query(`update payment_attempts set reconcile_lease_token=$1,
            reconcile_lease_until=clock_timestamp()+interval '5 minutes'
          where provider='bachs' and provider_session_id is not null and order_id not in
            (select id from orders where order_reference=any($2::text[]))`, [randomUUID(), [fairReference1, fairReference2]]);
        const firstFairScan = await fairPayments.reconcilePending(1);
        assert.equal(firstFairScan.scanned, 1);
        assert.equal(firstFairScan.succeeded, 0, "first, older open checkout gets its initial scan");
        const secondFairScan = await fairPayments.reconcilePending(1);
        assert.equal(secondFairScan.scanned, 1);
        assert.equal(secondFairScan.succeeded, 1, "a repeated bounded scan advances to the newer successful payment");
        assert.equal((await pool.query("select order_status from orders where order_reference=$1", [fairReference2])).rows[0]!.order_status, "paid");

        const ambiguousFixture = await makeFixture(`ambiguous-payment-${randomUUID().slice(0, 8)}`, [5]);
        const ambiguousOrder = await commerce.checkout(`payment-ambiguous-${randomUUID()}`, { ...payload, items: [{ variantId: ambiguousFixture.variantIds[0]!, quantity: 4 }] });
        assert.equal(ambiguousOrder.replay, false);
        if (ambiguousOrder.replay) assert.fail("new ambiguous payment order must return its token");
        const ambiguousReference = String(ambiguousOrder.data.orderReference);
        const ambiguousToken = String(ambiguousOrder.data.paymentInitiationToken);
        let ambiguousProviderCalls = 0;
        let sessionState: "open" | "expired" | "succeeded" = "open";
        const ambiguousGateway = {
          ...gateway,
          initiateCheckout: async () => { ambiguousProviderCalls += 1; throw new ProviderError("Bachs", "ambiguous", true); },
          getCheckoutSession: async (checkoutId: string) => checkoutId === fairSession1 ? ({
            checkoutId, status: "expired", paymentStatus: "expired", amount: "100.00", currency: "NGN", reference: fairReference1,
          }) : ({
            checkoutId, status: sessionState === "succeeded" ? "completed" : sessionState,
            paymentStatus: sessionState === "succeeded" ? "succeeded" : sessionState === "expired" ? "expired" : "open",
            amount: "100.00", currency: "NGN", reference: ambiguousReference,
            ...(sessionState === "succeeded" ? { chargeId: "ch_late_success", chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN" } : {}),
          }),
          getPayment: async () => sessionState === "succeeded" ? ({ paymentId: "ch_late_success", checkoutId: "chk_operator_adopted", status: "succeeded", refundable: true,
            amount: "102.00", amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
            merchantBearsCost: false, feePaidBy: "customer" }) : (() => { throw new Error("an unpaid checkout must not query a charge"); })(),
          normalizePaymentEvent: () => ({ eventId: "evt_late_success", type: "collection.succeeded", status: "succeeded" as const,
            providerSessionId: "chk_operator_adopted", chargeId: "ch_late_success", orderReference: ambiguousReference,
            amount: "100.00", currency: "NGN" }),
        };
        const ambiguousPayments = new PaymentService(database, inventory, ambiguousGateway as never);
        await assert.rejects(ambiguousPayments.initiate(ambiguousReference, ambiguousToken), (error: unknown) => statusCode(error) === 503);
        assert.equal(ambiguousProviderCalls, 1);
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [ambiguousFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "ambiguous provider outcome keeps the stock reservation held");
        const reportedAmbiguous = await ambiguousPayments.listAmbiguousInitiations(0);
        assert.ok(reportedAmbiguous.some((attempt) => attempt.orderReference === ambiguousReference),
          "dispatches without persisted sessions are durably visible to operators");
        assert.deepEqual(await ambiguousPayments.adoptKnownSession(ambiguousReference, "chk_operator_adopted", "reqlog_existing_session_01"), { adopted: true });
        await ambiguousPayments.initiate(ambiguousReference, ambiguousToken);
        assert.equal(ambiguousProviderCalls, 1, "resuming an adopted unknown session never blindly repeats POST");
        await ambiguousPayments.reconcilePending();
        assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [ambiguousFixture.variantIds[0]])).rows[0]!.reserved), 4,
          "an open checkout cannot release its reservation");
        sessionState = "expired";
        const closure = await ambiguousPayments.reconcilePending();
        assert.equal(closure.closed, 1, "only a provider-confirmed terminal checkout releases stock");
        const released = (await pool.query<{ checkoutStatus: string; orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number }>(
          `select ca.status as "checkoutStatus",o.order_status as "orderStatus",pa.status as "paymentStatus",
                  sr.status as "reservationStatus",vs.reserved
           from orders o join checkout_attempts ca on ca.id=o.checkout_attempt_id
           join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [ambiguousReference])).rows[0]!;
        assert.deepEqual(released, { checkoutStatus: "expired", orderStatus: "cancelled", paymentStatus: "cancelled", reservationStatus: "released", reserved: 0 });
        const lateEvent = Buffer.from(JSON.stringify({ id: "evt_late_success", type: "collection.succeeded", data: {
          checkout_id: "chk_operator_adopted", payment_id: "ch_late_success", reference: ambiguousReference,
          amount: "100.00", currency: "NGN",
        } }));
        assert.deepEqual(await ambiguousPayments.receiveWebhook(lateEvent, "signed-test-value", undefined), { accepted: true, duplicate: false });
        const staleCancelledInquiry = await ambiguousPayments.reconcilePending();
        assert.equal(staleCancelledInquiry.closed, 0);
        assert.notEqual((await pool.query("select processing_status from provider_webhook_events where provider_event_id='evt_late_success'")).rows[0]!.processing_status,
          "processed", "a signed success event cannot be acknowledged using a stale expired session snapshot");
        sessionState = "succeeded";
        const lateResult = await ambiguousPayments.reconcilePending();
        assert.equal(lateResult.held, 1, "a captured payment without an active reservation is reported as held");
        assert.equal(lateResult.succeeded, 0, "a manual financial hold is not reported as a normal paid order");
        const lateState = (await pool.query<{ checkoutStatus: string; orderStatus: string; paymentStatus: string; reservationStatus: string; reserved: number; providerReference: string; providerAmountPaid: string; providerCurrency: string; providerRefundable: boolean; providerPaymentMethod: string }>(
          `select ca.status as "checkoutStatus",o.order_status as "orderStatus",pa.status as "paymentStatus",
                  sr.status as "reservationStatus",vs.reserved,pa.provider_reference as "providerReference",
                  pa.provider_amount_paid as "providerAmountPaid",pa.provider_currency as "providerCurrency",
                  pa.provider_is_refundable as "providerRefundable",pa.provider_payment_method as "providerPaymentMethod"
           from orders o join checkout_attempts ca on ca.id=o.checkout_attempt_id
           join payment_attempts pa on pa.order_id=o.id join stock_reservations sr on sr.order_id=o.id
           join variant_stock vs on vs.variant_id=sr.variant_id where o.order_reference=$1`, [ambiguousReference])).rows[0]!;
        assert.deepEqual(lateState, { checkoutStatus: "expired", orderStatus: "on_hold", paymentStatus: "on_hold",
          reservationStatus: "released", reserved: 0, providerReference: "ch_late_success", providerAmountPaid: "102.00",
          providerCurrency: "NGN", providerRefundable: true, providerPaymentMethod: "NGN_CARD" },
          "a late successful collection is surfaced for manual resolution without reopening released stock");
        assert.equal(Number((await pool.query("select count(*)::int as count from provider_webhook_events where provider_event_id='evt_late_success' and processing_status='processed'")).rows[0]!.count), 1);
        assert.equal(Number((await pool.query("select count(*)::int as count from payment_events where payment_attempt_id=(select payment_attempts.id from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1) and event_type='late_or_unreserved_success'", [ambiguousReference])).rows[0]!.count), 1);
        const repeatedLateScan = await ambiguousPayments.reconcilePending();
        assert.equal(repeatedLateScan.scanned, 0, "recorded captured-funds holds leave automatic reconciliation");
        assert.equal(repeatedLateScan.succeeded, 0);
        assert.equal(repeatedLateScan.held, 0, "an already recorded captured-funds hold is an idempotent no-op");
        assert.equal(Number((await pool.query("select count(*)::int as count from payment_events where payment_attempt_id=(select payment_attempts.id from payment_attempts join orders on orders.id=payment_attempts.order_id where order_reference=$1) and event_type='late_or_unreserved_success'", [ambiguousReference])).rows[0]!.count), 1);
        sessionState = "expired";
        const staleExpiredScan = await ambiguousPayments.reconcilePending();
        assert.equal(staleExpiredScan.scanned, 0, "a durable captured-funds hold is not retried as an unpaid checkout");
        const afterStaleExpiry = (await pool.query("select order_status from orders where order_reference=$1", [ambiguousReference])).rows[0]!.order_status;
        assert.equal(afterStaleExpiry, "on_hold", "an expiry observation cannot cancel a previously confirmed captured-funds hold");
      });

      await catalogue.adminProductUpdate(fixture.productId, { name: "Product renamed after checkout" });
      await pool.query("update product_variants set price_kobo=9900 where id=$1", [fixture.variantIds[0]]);
      const afterProductEdit = await commerce.guestOrder(orderReference, rawToken) as {
        items: Array<{ productName: string; sku: string; unitPrice: { amountKobo: number } }>;
      };
      const originalItem = afterProductEdit.items.find((item) => item.sku === `INV-${fixtureSlug}-0`);
      assert.ok(originalItem, "the edited variant retains its original snapshot SKU");
      assert.equal(originalItem.unitPrice.amountKobo, 2500,
        "catalogue price changes do not rewrite the edited order item snapshot");
      assert.match(originalItem.productName, /^Inventory guest-/);

      const rollbackKey = `guest-rollback-${randomUUID()}`;
      const rollbackFixture = await makeFixture(`guest-rollback-${randomUUID().slice(0, 8)}`, [3]);
      const rollbackPayload = { ...payload, items: [{ variantId: rollbackFixture.variantIds[0]!, quantity: 1 }] };
      await assert.rejects(commerce.checkout(rollbackKey, { ...rollbackPayload, acceptedPolicyVersionId: randomUUID() }), (error: unknown) => statusCode(error) === 409);
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [rollbackKey])).rows[0]!.count), 0,
        "stale policy rolls back the newly claimed idempotency row");
      const retryAfterRollback = await commerce.checkout(rollbackKey, rollbackPayload);
      assert.equal(retryAfterRollback.replay, false, "rolled-back checkout key is safely reusable");
      assert.deepEqual((await pool.query<{ customerWhatsapp: string | null; customerOrderNote: string | null }>(
        `select customer_whatsapp as "customerWhatsapp",customer_order_note as "customerOrderNote" from orders where checkout_attempt_id=(select id from checkout_attempts where idempotency_key=$1)`, [rollbackKey])).rows[0],
      { customerWhatsapp: null, customerOrderNote: null }, "legacy checkout requests persist no fabricated contact fields");

      const concurrentFixture = await makeFixture(`guest-race-${randomUUID().slice(0, 8)}`, [1]);
      const concurrentPayload = {
        ...payload,
        items: [{ variantId: concurrentFixture.variantIds[0]!, quantity: 1 }],
        customer: { ...customer, email: `race-${randomUUID()}@example.invalid` },
      };
      const sameKey = `guest-concurrent-${randomUUID()}`;
      const duplicateResults = await Promise.allSettled([
        commerce.checkout(sameKey, concurrentPayload),
        commerce.checkout(sameKey, concurrentPayload),
      ]);
      assert.equal(duplicateResults.filter((result) => result.status === "fulfilled" && !result.value.replay).length, 1,
        "concurrent same-key requests create one order");
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [sameKey])).rows[0]!.count), 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations r join checkout_attempts c on c.id=r.checkout_attempt_id where c.idempotency_key=$1", [sameKey])).rows[0]!.count), 0);

      const stockRaceFixture = await makeFixture(`guest-stock-${randomUUID().slice(0, 8)}`, [1]);
      const stockRace = await Promise.allSettled([
        commerce.checkout(`stock-race-a-${randomUUID()}`, { ...payload, items: [{ variantId: stockRaceFixture.variantIds[0]!, quantity: 1 }] }),
        commerce.checkout(`stock-race-b-${randomUUID()}`, { ...payload, items: [{ variantId: stockRaceFixture.variantIds[0]!, quantity: 1 }] }),
      ]);
      assert.equal(stockRace.filter((result) => result.status === "fulfilled" && !result.value.replay).length, 2,
        "unpaid orders may both pass an availability check for the same final unit");
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [stockRaceFixture.variantIds[0]])).rows[0]!.reserved), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where variant_id=$1", [stockRaceFixture.variantIds[0]])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select on_hand from variant_stock where variant_id=$1", [stockRaceFixture.variantIds[0]])).rows[0]!.on_hand), 1);

      const denied = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      await assert.rejects(denied.rotateGuestOrderToken(orderReference, "verified support case", "guest_link_lost"), (error: unknown) => statusCode(error) === 403,
        "unwired support authorization fails closed");
      const rotated = await commerce.rotateGuestOrderToken(orderReference, "support-case-opaque-id", "guest_link_lost");
      assert.equal(rotated.token.length, 43);
      const rotatedTokenLifetimeSeconds = Math.round((rotated.expiresAt.getTime() - Date.now()) / 1000);
      assert.ok(rotatedTokenLifetimeSeconds >= 7_775_998 && rotatedTokenLifetimeSeconds <= 7_776_000);
      const storedRotatedHash = (await pool.query<{ tokenHash: string }>(
        "select token_hash as \"tokenHash\" from guest_order_tokens where order_id=$1 and revoked_at is null", [persisted.id])).rows[0]!.tokenHash;
      assert.equal(storedRotatedHash, createHash("sha256").update(rotated.token).digest("hex"), "reissue stores only the replacement token hash");
      await assert.rejects(commerce.guestOrder(orderReference, rawToken), (error: unknown) => statusCode(error) === 404,
        "rotation invalidates the previous token");
      assert.equal((await commerce.guestOrder(orderReference, rotated.token) as { orderReference: string }).orderReference, orderReference);
      const beforeConcurrentRecovery = (await pool.query<{ total: string; orderStatus: string; policyId: string; itemCount: number; paymentCount: number }>(
        `select o.product_total_kobo::text as total,o.order_status as "orderStatus",o.accepted_policy_version_id as "policyId",
                (select count(*)::int from order_items where order_id=o.id) as "itemCount",
                (select count(*)::int from payment_attempts where order_id=o.id) as "paymentCount"
         from orders o where o.id=$1`, [persisted.id])).rows[0]!;
      const concurrentRecoveryAuthorizer = { authorize: async () => ({ actorAdminId: 1, verificationId: randomUUID() }) };
      const concurrentRecoveryServices = [
        new CommerceService(database, inventory, policyService, concurrentRecoveryAuthorizer),
        new CommerceService(database, inventory, policyService, concurrentRecoveryAuthorizer),
      ];
      const concurrentRecoveries = await Promise.all(concurrentRecoveryServices.map((service) =>
        service.rotateGuestOrderToken(orderReference, "approved-case-reference", "guest_link_lost")));
      const concurrentTokenResults = await Promise.all(concurrentRecoveries.map(async (candidate) => {
        try { await commerce.guestOrder(orderReference, candidate.token); return candidate.token; }
        catch { return null; }
      }));
      const activeConcurrentTokens = concurrentTokenResults.filter((candidate): candidate is string => candidate !== null);
      assert.equal(activeConcurrentTokens.length, 1, "concurrent recoveries leave exactly one usable credential");
      assert.equal(Number((await pool.query("select count(*)::int as count from guest_order_tokens where order_id=$1 and revoked_at is null", [persisted.id])).rows[0]!.count), 1,
        "the database contains one active token after concurrent recovery");
      const afterConcurrentRecovery = (await pool.query<{ total: string; orderStatus: string; policyId: string; itemCount: number; paymentCount: number }>(
        `select o.product_total_kobo::text as total,o.order_status as "orderStatus",o.accepted_policy_version_id as "policyId",
                (select count(*)::int from order_items where order_id=o.id) as "itemCount",
                (select count(*)::int from payment_attempts where order_id=o.id) as "paymentCount"
         from orders o where o.id=$1`, [persisted.id])).rows[0]!;
      assert.deepEqual(afterConcurrentRecovery, beforeConcurrentRecovery, "token recovery leaves financial, item, state, and policy records unchanged");
      const tokenRowsBeforeAuditFailure = Number((await pool.query("select count(*)::int as count from guest_order_tokens where order_id=$1", [persisted.id])).rows[0]!.count);
      await pool.query(`create or replace function synthetic_fail_rotation_audit() returns trigger language plpgsql as $$
        begin
          if new.action = 'guest_order_token.rotated' then raise exception 'forced  audit failure'; end if;
          return new;
        end;
      $$`);
      await pool.query("drop trigger if exists synthetic_fail_rotation_audit_trigger on audit_events");
      await pool.query(`create trigger synthetic_fail_rotation_audit_trigger before insert on audit_events
        for each row execute function synthetic_fail_rotation_audit()`);
      try {
        await assert.rejects(concurrentRecoveryServices[0]!.rotateGuestOrderToken(orderReference, "approved-case-reference", "guest_link_lost"));
      } finally {
        await pool.query("drop trigger if exists synthetic_fail_rotation_audit_trigger on audit_events");
        await pool.query("drop function if exists synthetic_fail_rotation_audit()");
      }
      assert.equal(Number((await pool.query("select count(*)::int as count from guest_order_tokens where order_id=$1", [persisted.id])).rows[0]!.count), tokenRowsBeforeAuditFailure,
        "audit failure rolls back both revocation and replacement insertion");
      assert.equal((await commerce.guestOrder(orderReference, activeConcurrentTokens[0]!) as { orderReference: string }).orderReference, orderReference,
        "audit failure preserves the prior active token");
      const corrected = await commerce.correctGuestOrderDetails(orderReference,
        { email: "corrected@example.invalid", deliveryAddress: { line1: "11 New Road", city: "Abuja", state: "FCT", country: "NG" } },
        "CUSTOMER_CORRECTION", "support-case-opaque-id");
      assert.deepEqual(corrected.changedFields.sort(), ["deliveryAddress", "email"]);
      const afterCorrection = (await pool.query<{ total: string; acceptedPolicyContent: string }>(
        "select product_total_kobo::text as total,accepted_policy_content as \"acceptedPolicyContent\" from orders where id=$1", [persisted.id])).rows[0]!;
      assert.equal(afterCorrection.total, "7500");
      assert.equal(afterCorrection.acceptedPolicyContent, currentPolicy.content);
      assert.equal(Number((await pool.query("select count(*)::int as count from order_items where order_id=$1", [persisted.id])).rows[0]!.count), 2);
      const recoveryAudit = (await pool.query<{ details: { verificationId?: string; changedFields?: string[]; reasonCode?: string }; action: string }>(
        `select action,details from audit_events where entity_id=$1 and (action like 'guest_order.%' or action like 'guest_order_token.%') order by occurred_at`, [persisted.id])).rows;
      assert.ok(recoveryAudit.some((event) => event.action === "guest_order.details_corrected" && event.details.changedFields?.includes("email")));
      assert.ok(recoveryAudit.every((event) => !JSON.stringify(event.details).includes("corrected@example.invalid")),
        "recovery and correction audit data must not contain customer PII or raw tokens");
      assert.ok(recoveryAudit.some((event) => event.action === "guest_order_token.rotated" && event.details.reasonCode === "guest_link_lost" && event.details.verificationId),
        "rotation audit records the approved-reason proposal and opaque verification decision");
      assert.ok(recoveryAudit.every((event) => !JSON.stringify(event.details).includes(rotated.token) &&
        !JSON.stringify(event.details).includes(activeConcurrentTokens[0]!)), "audit details never store guest tokens");
      await commerce.revokeGuestOrderToken(orderReference, "support-case-opaque-id");
      await assert.rejects(commerce.guestOrder(orderReference, activeConcurrentTokens[0]!), (error: unknown) => statusCode(error) === 404);

      const nearExpiryToken = randomBytes(32).toString("base64url");
      const nearExpiryHash = createHash("sha256").update(nearExpiryToken).digest("hex");
      await pool.query(
        `with tick as (select statement_timestamp() as now_at)
         insert into guest_order_tokens (order_id,token_hash,issued_at,expires_at)
         select $1,$2,tick.now_at-interval '2160 hours'+interval '3 seconds',tick.now_at+interval '3 seconds' from tick`,
        [persisted.id, nearExpiryHash],
      );
      assert.equal((await commerce.guestOrder(orderReference, nearExpiryToken) as { orderReference: string }).orderReference, orderReference,
        "guest token remains valid immediately before its 90-day expiry");
      await pool.query("select pg_sleep(3.05)");
      await assert.rejects(commerce.guestOrder(orderReference, nearExpiryToken), (error: unknown) => statusCode(error) === 404,
        "guest token is rejected at and after its absolute expiry");
      await pool.query("update guest_order_tokens set revoked_at=clock_timestamp() where token_hash=$1", [nearExpiryHash]);

      const atBoundaryToken = randomBytes(32).toString("base64url");
      const atBoundaryHash = createHash("sha256").update(atBoundaryToken).digest("hex");
      const boundaryToken = (await pool.query<{ lifetime: string }>(
        `with tick as (select statement_timestamp() as now_at)
         insert into guest_order_tokens (order_id,token_hash,issued_at,expires_at)
         select $1,$2,tick.now_at-interval '2160 hours',tick.now_at from tick
         returning extract(epoch from expires_at-issued_at)::text as lifetime`, [persisted.id, atBoundaryHash])).rows[0]!;
      assert.equal(boundaryToken.lifetime, "7776000.000000");
      await assert.rejects(commerce.guestOrder(orderReference, atBoundaryToken), (error: unknown) => statusCode(error) === 404,
        "the strict expires_at > statement_timestamp check denies a token at its expiry boundary");

      const correctionDenied = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      await assert.rejects(correctionDenied.correctGuestOrderDetails(orderReference, { phone: "+2348000000001" }, "CONTACT_FIX", "case"),
        (error: unknown) => statusCode(error) === 403, "unauthorized corrections fail closed");
    });

    await t.test("failure after token insertion rolls the complete checkout back", async () => {
      const fixture = await makeFixture(`guest-rollback-late-${randomUUID().slice(0, 8)}`, [2]);
      const database = drizzle(pool, { schema: commerceSchema });
      const currentPolicy = await policyService.current();
      const commerce = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      const key = `guest-late-rollback-${randomUUID()}`;
      const customer = {
        name: "Rollback Guest",
        email: `rollback-${randomUUID()}@example.invalid`,
        phone: "+2348000000000",
        deliveryAddress: { line1: "1 Test Road", city: "Lagos", state: "Lagos", country: "NG" },
      };

      await pool.query(`create or replace function synthetic_fail_token_issue_audit() returns trigger language plpgsql as $$
        begin
          if new.action = 'guest_order_token.issued' then
            raise exception 'forced  rollback after token insertion';
          end if;
          return new;
        end;
      $$`);
      await pool.query("drop trigger if exists synthetic_fail_token_issue_audit_trigger on audit_events");
      await pool.query(`create trigger synthetic_fail_token_issue_audit_trigger before insert on audit_events
        for each row execute function synthetic_fail_token_issue_audit()`);
      try {
        await assert.rejects(commerce.checkout(key, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }],
          customer,
          acceptedPolicyVersionId: currentPolicy.versionId,
          policyAccepted: true,
        }));
      } finally {
        await pool.query("drop trigger if exists synthetic_fail_token_issue_audit_trigger on audit_events");
        await pool.query("drop function if exists synthetic_fail_token_issue_audit()");
      }
      assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from orders where checkout_attempt_id in (select id from checkout_attempts where idempotency_key=$1)", [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from stock_reservations where checkout_attempt_id in (select id from checkout_attempts where idempotency_key=$1)", [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query(`select count(*)::int as count from guest_order_tokens t
        join orders o on o.id=t.order_id join checkout_attempts ca on ca.id=o.checkout_attempt_id where ca.idempotency_key=$1`, [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query(`select count(*)::int as count from payment_attempts pa
        join orders o on o.id=pa.order_id join checkout_attempts ca on ca.id=o.checkout_attempt_id where ca.idempotency_key=$1`, [key])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select count(*)::int as count from email_outbox where recipient=$1", [customer.email])).rows[0]!.count), 0);
      assert.equal(Number((await pool.query("select reserved from variant_stock where variant_id=$1", [fixture.variantIds[0]])).rows[0]!.reserved), 0,
        "stock remains untouched when a later audit insert fails");
    });

    await t.test("checkout serializes catalogue price changes and both policy publication orders", async () => {
      const database = drizzle(pool, { schema: commerceSchema });
      const catalogue = new CatalogueService(database);
      const commerce = new CommerceService(database, inventory, policyService, { authorize: async () => null });
      const fixture = await makeFixture(`guest-locks-${randomUUID().slice(0, 8)}`, [3]);
      const customer = {
        name: "Lock Order Guest",
        email: `lock-${randomUUID()}@example.invalid`,
        phone: "+2348000000000",
        deliveryAddress: { line1: "2 Test Road", city: "Lagos", state: "Lagos", country: "NG" },
      };
      await pool.query("drop trigger if exists synthetic_pause_order_insert on orders");
      await pool.query("drop function if exists synthetic_pause_order_insert()");
      await pool.query("drop trigger if exists synthetic_pause_variant_update on product_variants");
      await pool.query("drop function if exists synthetic_pause_variant_update()");
      await pool.query(`create or replace function synthetic_pause_order_insert() returns trigger language plpgsql as $$
        begin
          perform pg_sleep(0.8);
          return new;
        end;
      $$`);
      await pool.query(`create trigger synthetic_pause_order_insert before insert on orders
        for each row execute function synthetic_pause_order_insert()`);
      await pool.query(`create or replace function synthetic_pause_variant_update() returns trigger language plpgsql as $$
        begin
          perform pg_sleep(0.8);
          return new;
        end;
      $$`);
      await pool.query(`create trigger synthetic_pause_variant_update before update of price_kobo on product_variants
        for each row execute function synthetic_pause_variant_update()`);
      try {
        const initialPolicy = await policyService.current();
        const firstKey = `price-lock-${randomUUID()}`;
        const priceUpdate = catalogue.adminVariantUpdate(fixture.variantIds[0]!, { priceKobo: 9700 });
        await waitForPostgresWaitEvent(pool, "PgSleep", "%update product_variants set%");
        const firstCheckoutPromise = commerce.checkout(firstKey, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }], customer,
          acceptedPolicyVersionId: initialPolicy.versionId, policyAccepted: true,
        });
        await waitForLockWaiters(pool, 1, "from products where id=$1 for share");
        await priceUpdate;
        const firstCheckout = await firstCheckoutPromise;
        if (firstCheckout.replay) assert.fail("catalogue lock checkout must create a new order");
        const firstOrder = (await pool.query<{ id: string; acceptedPolicyVersionId: string }>(
          "select id,accepted_policy_version_id as \"acceptedPolicyVersionId\" from orders where order_reference=$1",
          [firstCheckout.data.orderReference])).rows[0]!;
        assert.equal(firstOrder.acceptedPolicyVersionId, initialPolicy.versionId);
        assert.equal((await pool.query("select unit_price_kobo::text as price from order_items where order_id=$1", [firstOrder.id])).rows[0]!.price, "9700",
          "checkout waits for a concurrent catalogue price update and snapshots its committed value");
        assert.equal((await pool.query("select price_kobo::text as price from product_variants where id=$1", [fixture.variantIds[0]])).rows[0]!.price, "9700");

        const oldPolicy = await policyService.current();
        let markPublisherReady!: () => void;
        let allowPublisherCommit!: () => void;
        const publisherReady = new Promise<void>((resolve) => { markPublisherReady = resolve; });
        const publisherCanCommit = new Promise<void>((resolve) => { allowPublisherCommit = resolve; });
        const publisher = database.transaction(async (tx) => {
          const published = await policyService.publishVersionInTransaction(tx, policyBundleContent("Policy publication wins first"), adminId);
          markPublisherReady();
          await publisherCanCommit;
          return published;
        });
        await publisherReady;
        const staleKey = `policy-publisher-first-${randomUUID()}`;
        const staleCheckout = commerce.checkout(staleKey, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }], customer: { ...customer, email: `stale-${randomUUID()}@example.invalid` },
          acceptedPolicyVersionId: oldPolicy.versionId, policyAccepted: true,
        });
        try {
          await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for share");
        } finally {
          allowPublisherCommit();
        }
        const publishedFirst = await publisher;
        await assert.rejects(staleCheckout, (error: unknown) => statusCode(error) === 409,
          "a checkout queued behind publication rejects the now-stale policy");
        assert.equal(Number((await pool.query("select count(*)::int as count from checkout_attempts where idempotency_key=$1", [staleKey])).rows[0]!.count), 0);

        const checkoutPolicy = await policyService.current();
        const checkoutFirstKey = `checkout-policy-first-${randomUUID()}`;
        const checkoutFirstPromise = commerce.checkout(checkoutFirstKey, {
          items: [{ variantId: fixture.variantIds[0]!, quantity: 1 }], customer: { ...customer, email: `first-${randomUUID()}@example.invalid` },
          acceptedPolicyVersionId: checkoutPolicy.versionId, policyAccepted: true,
        });
        await waitForPostgresWaitEvent(pool, "PgSleep", "%insert into orders%");
        const publisherWaiting = database.transaction((tx) => policyService.publishVersionInTransaction(tx, policyBundleContent("Checkout commits first"), adminId));
        await waitForLockWaiters(pool, 1, "from active_policy where id = 1 for update");
        const checkoutFirst = await checkoutFirstPromise;
        const publishedAfterCheckout = await publisherWaiting;
        if (checkoutFirst.replay) assert.fail("checkout-first publication race must create a new order");
        const checkoutFirstRow = (await pool.query<{ acceptedPolicyVersionId: string }>(
          "select accepted_policy_version_id as \"acceptedPolicyVersionId\" from orders where order_reference=$1",
          [checkoutFirst.data.orderReference])).rows[0]!;
        assert.equal(checkoutFirstRow.acceptedPolicyVersionId, checkoutPolicy.versionId,
          "checkout holding the shared policy lock commits its accepted version before the waiting publisher");
        assert.notEqual(publishedAfterCheckout.versionId, publishedFirst.versionId);
      } finally {
        await pool.query("drop trigger if exists synthetic_pause_order_insert on orders");
        await pool.query("drop function if exists synthetic_pause_order_insert()");
        await pool.query("drop trigger if exists synthetic_pause_variant_update on product_variants");
        await pool.query("drop function if exists synthetic_pause_variant_update()");
      }
    });
  });

  await context.test("owner policy draft and publication lifecycle is authorized, revisioned, and atomic", async () => {
    const previousEnv = new Map(["DATABASE_URL", "ADMIN_BFF_KEYS", "ADMIN_AUTH_ORIGIN", "ADMIN_AUTH_ENCRYPTION_KEYS", "ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID"]
      .map((key) => [key, process.env[key]] as const));
    const bffKey = randomBytes(32).toString("base64url");
    process.env.DATABASE_URL = connectionString;
    process.env.ADMIN_BFF_KEYS = JSON.stringify({ current: bffKey });
    process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.invalid";
    process.env.ADMIN_AUTH_ENCRYPTION_KEYS = JSON.stringify({ current: randomBytes(32).toString("base64url") });
    process.env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID = "current";
    await pool.query("delete from policy_drafts");
    await pool.query("update admin_users set mfa_state='active', disabled_at=null where id=1");
    const sessionToken = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(sessionToken).digest("hex");
    const csrfHash = createHash("sha256").update(csrfToken).digest("hex");
    await pool.query(`insert into admin_sessions(admin_user_id,token_hash,csrf_token_hash,credential_version,expires_at)
      values(1,$1,$2,(select credential_version from admin_users where id=1),clock_timestamp()+interval '1 hour')`,
    [tokenHash, csrfHash]);
    const app = await createApiApplication(AppModule);
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}/v1`;
    const headers = {
      "content-type": "application/json", origin: "https://admin.example.invalid",
      "x-auray-bff-key-id": "current", "x-auray-bff-key": bffKey,
      authorization: `Bearer ${sessionToken}`, "x-csrf-token": csrfToken,
    };
    const send = (path: string, method = "GET", body?: unknown, overrides: Record<string, string> = {}) =>
      fetch(`${base}${path}`, { method, headers: { ...headers, ...overrides }, body: body === undefined ? undefined : JSON.stringify(body) });
    const waitForApiLock = async (pattern: string) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waiting = await pool.query<{ count: number }>(
          `select count(*)::int as count from pg_stat_activity
           where pid <> pg_backend_pid() and wait_event_type='Lock' and query ilike $1`,
          [`%${pattern}%`]);
        if (waiting.rows[0]!.count > 0) return;
        await new Promise((resolvePoll) => setTimeout(resolvePoll, 25));
      }
      assert.fail(`timed out waiting for API lock on ${pattern}`);
    };
    try {
      const activeBefore = await policyService.current();
      const noBff = await send("/admin/policies/draft", "GET", undefined, { "x-auray-bff-key": "invalid" });
      assert.equal(noBff.status, 401);
      const noSession = await send("/admin/policies/draft", "GET", undefined, { authorization: "" });
      assert.equal(noSession.status, 401);
      for (const path of [
        "/admin/analytics/overview?period=today", "/admin/analytics/trends?period=today",
        "/admin/analytics/products?period=today", "/admin/analytics/inventory", "/admin/analytics/recent-orders",
      ]) {
        const analyticsNoSession = await send(path, "GET", undefined, { authorization: "" });
        assert.equal(analyticsNoSession.status, 401, `${path} requires owner authentication`);
        assert.deepEqual(await analyticsNoSession.json(), { error: { code: "OWNER_SESSION_REQUIRED", message: "Sign in to view analytics." } });
        assert.equal(analyticsNoSession.headers.get("cache-control"), "no-store");
        assert.equal(analyticsNoSession.headers.get("referrer-policy"), "no-referrer");
      }
      const analyticsInvalidSession = await send("/admin/analytics/overview?period=today", "GET", undefined, { authorization: `Bearer ${randomBytes(32).toString("base64url")}` });
      assert.equal(analyticsInvalidSession.status, 401, "a valid BFF credential and malformed owner session cannot access analytics");
      const expiredAnalyticsToken = randomBytes(32).toString("base64url");
      await pool.query(`insert into admin_sessions(admin_user_id,token_hash,csrf_token_hash,credential_version,created_at,expires_at)
        values(1,$1,$2,(select credential_version from admin_users where id=1),clock_timestamp()-interval '2 minutes',clock_timestamp()-interval '1 minute')`,
      [createHash("sha256").update(expiredAnalyticsToken).digest("hex"), createHash("sha256").update(randomBytes(32)).digest("hex")]);
      const analyticsExpiredSession = await send("/admin/analytics/overview?period=today", "GET", undefined, { authorization: `Bearer ${expiredAnalyticsToken}` });
      assert.equal(analyticsExpiredSession.status, 401, "expired owner sessions are rejected");
      const revokedAnalyticsToken = randomBytes(32).toString("base64url");
      await pool.query(`insert into admin_sessions(admin_user_id,token_hash,csrf_token_hash,credential_version,expires_at,revoked_at)
        values(1,$1,$2,(select credential_version from admin_users where id=1),clock_timestamp()+interval '1 hour',clock_timestamp())`,
      [createHash("sha256").update(revokedAnalyticsToken).digest("hex"), createHash("sha256").update(randomBytes(32)).digest("hex")]);
      const analyticsRevokedSession = await send("/admin/analytics/overview?period=today", "GET", undefined, { authorization: `Bearer ${revokedAnalyticsToken}` });
      assert.equal(analyticsRevokedSession.status, 401, "revoked owner sessions are rejected");
      for (const path of [
        "/admin/analytics/overview?period=today", "/admin/analytics/trends?period=today",
        "/admin/analytics/products?period=today&sort=revenue&limit=10", "/admin/analytics/inventory", "/admin/analytics/recent-orders",
      ]) {
        const authorizedAnalytics = await send(path);
        assert.equal(authorizedAnalytics.status, 200, `${path} accepts an authenticated owner`);
        assert.equal(authorizedAnalytics.headers.get("cache-control"), "no-store");
        assert.equal(authorizedAnalytics.headers.get("referrer-policy"), "no-referrer");
        const payload = await authorizedAnalytics.json() as { data?: Record<string, unknown> };
        assert.ok(payload.data, `${path} uses the documented data envelope`);
        if (path.includes("/overview")) {
          assert.ok(payload.data.period && payload.data.comparison && payload.data.metrics && payload.data.operations);
          const customers = payload.data.customers as { state?: string; reason?: string };
          assert.ok(customers.state === "available" || customers.state === "unavailable");
          if (customers.state === "unavailable") assert.equal(customers.reason, "CUSTOMER_READS_DISABLED");
        } else if (path.includes("/trends")) {
          assert.ok(payload.data.period && payload.data.comparison && Array.isArray(payload.data.buckets));
          const customers = payload.data.customers as { state?: string; buckets?: unknown[] };
          assert.ok(customers.state === "available" || customers.state === "unavailable");
          if (customers.state === "available") assert.ok(Array.isArray(customers.buckets));
        } else if (path.includes("/products")) {
          assert.ok(payload.data.period && payload.data.comparison && Array.isArray(payload.data.data));
          assert.equal(payload.data.sort, "revenue");
        } else if (path.includes("/inventory")) {
          assert.equal(typeof payload.data.lowStockThreshold, "number");
          assert.ok(Array.isArray(payload.data.alerts));
        } else assert.ok(Array.isArray(payload.data.data));
      }
      const analyticsInvalidPeriod = await send("/admin/analytics/overview?period=not-a-period");
      assert.equal(analyticsInvalidPeriod.status, 422);
      assert.deepEqual(await analyticsInvalidPeriod.json(), { error: { code: "VALIDATION_FAILED", message: "The analytics query is invalid." } });
      const analyticsDuplicatePeriod = await send("/admin/analytics/overview?period=today&period=this_week");
      assert.equal(analyticsDuplicatePeriod.status, 422, "duplicate period query parameters are rejected");
      const analyticsInvalidProductSort = await send("/admin/analytics/products?period=today&sort=profit");
      assert.equal(analyticsInvalidProductSort.status, 422, "unsupported product sort is rejected");
      const noCsrf = await send("/admin/policies/draft", "PUT", { content: "Private draft", expectedRevision: null }, { "x-csrf-token": "" });
      assert.equal(noCsrf.status, 403);
      const wrongOrigin = await send("/admin/policies/draft", "PUT", { content: "Private draft", expectedRevision: null }, { origin: "https://wrong.example.invalid" });
      assert.equal(wrongOrigin.status, 403);
      assert.equal((await send("/admin/policies/draft")).status, 200);
      assert.equal((await send("/admin/policies/draft", "PUT", { content: "invalid\u0000copy", expectedRevision: null })).status, 422,
        "policy text containing NUL is rejected before PostgreSQL text handling");
      const initialBundle = policyBundleContent("Private draft text");
      const created = await send("/admin/policies/draft", "PUT", { content: initialBundle, expectedRevision: null });
      assert.equal(created.status, 200, await created.clone().text());
      assert.equal(((await created.json()) as { data: { revision: number } }).data.revision, 1);
      const preview = await send("/admin/policies/draft/preview");
      assert.equal(preview.status, 200);
      assert.equal(((await preview.json()) as { data: { content: string } }).data.content, initialBundle);
      assert.equal((await policyService.current()).versionId, activeBefore.versionId);
      const publicPolicyResponse = await fetch(`${base}/policies/current`);
      assert.equal(publicPolicyResponse.status, 200);
      const publicPolicy = (await publicPolicyResponse.json()) as { data: { versionId: string; content: string } };
      assert.equal(publicPolicy.data.versionId, activeBefore.versionId);
      assert.equal(publicPolicy.data.content, activeBefore.content);
      assert.equal(publicPolicy.data.content.includes("Private draft text"), false,
        "the public policy endpoint serves only the active published text");
      assert.equal((await send("/admin/policies/draft", "PUT", { content: "Stale edit", expectedRevision: null })).status, 409);
      const nextBundle = policyBundleContent("Policy version from owner");
      const saved = await send("/admin/policies/draft", "PUT", { content: nextBundle, expectedRevision: 1 });
      assert.equal(saved.status, 200);
      assert.equal(((await saved.json()) as { data: { revision: number } }).data.revision, 2);
      assert.equal((await send("/admin/policies/publish", "POST", { expectedRevision: 2, expectedActiveVersionId: activeBefore.versionId })).status, 422,
        "publication requires an explicit confirmation flag");
      const unknownDraftField = await send("/admin/policies/draft", "PUT", { content: "Unknown field", expectedRevision: 2, actorAdminId: 1 });
      assert.equal(unknownDraftField.status, 422,
        "the explicit policy DTO pipe rejects unknown fields in tsx and built code");
      assert.equal((await unknownDraftField.json() as { code: string }).code, "VALIDATION_FAILED");
      assert.equal((await send("/admin/policies/publish", "POST", { expectedRevision: 1, expectedActiveVersionId: activeBefore.versionId, confirm: true })).status, 409);
      assert.equal((await send("/admin/policies/publish", "POST", { expectedRevision: 2, expectedActiveVersionId: randomUUID(), confirm: true })).status, 409);
      const publishedResponse = await send("/admin/policies/publish", "POST", { expectedRevision: 2, expectedActiveVersionId: activeBefore.versionId, confirm: true });
      assert.equal(publishedResponse.status, 201, await publishedResponse.clone().text());
      const published = ((await publishedResponse.json()) as { data: { versionId: string; version: number } }).data;
      assert.equal((await policyService.current()).versionId, published.versionId);
      assert.equal(published.version, activeBefore.version + 1);
      assert.equal((await policyService.draft())!.revision, 3,
        "publishing advances the draft revision to invalidate stale tabs");
      const publishedRow = (await pool.query<{ content: string; published_by: number; content_sha256: string }>(
        "select content,published_by,content_sha256 from policy_versions where id=$1", [published.versionId])).rows[0]!;
      assert.equal(publishedRow.content, nextBundle);
      assert.equal(publishedRow.published_by, adminId,
        "publisher identity comes from the server-verified owner session");
      assert.equal(publishedRow.content_sha256, createHash("sha256").update(publishedRow.content).digest("hex"));
      assert.equal((await send("/admin/policies/publish", "POST", { expectedRevision: 2, expectedActiveVersionId: activeBefore.versionId, confirm: true })).status, 409,
        "the same draft revision cannot be published twice");
      const auditCountBeforeUnchanged = Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count);
      const versionCountBeforeUnchanged = Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count);
      const unchanged = await send("/admin/policies/publish", "POST", { expectedRevision: 3, expectedActiveVersionId: published.versionId, confirm: true });
      assert.equal(unchanged.status, 409, "the active text cannot be republished as a new version");
      assert.equal((await policyService.current()).versionId, published.versionId);
      assert.equal((await policyService.draft())!.revision, 3);
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count), versionCountBeforeUnchanged);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count), auditCountBeforeUnchanged);
      const stateBeforeReads = {
        activeId: (await policyService.current()).versionId,
        draftRevision: (await policyService.draft())!.revision,
        versionCount: Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count),
        auditCount: Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count),
      };
      assert.equal((await send("/admin/policies/draft/preview")).status, 200);
      const historyResponse = await send("/admin/policies/history");
      assert.equal(historyResponse.status, 200);
      assert.equal(((await historyResponse.json()) as { data: { versionId: string }[] }).data[0]!.versionId, published.versionId);
      const oldVersionResponse = await send(`/admin/policies/history/${activeBefore.versionId}`);
      assert.equal(oldVersionResponse.status, 200);
      assert.equal(((await oldVersionResponse.json()) as { data: { content: string } }).data.content, activeBefore.content,
        "historical published text is retrieved exactly");
      const olderPage = await send(`/admin/policies/history?beforeVersion=${published.version}`);
      assert.equal(olderPage.status, 200);
      assert.equal(((await olderPage.json()) as { data: { version: number }[] }).data[0]!.version, activeBefore.version,
        "history cursor returns earlier versions in descending order");
      assert.equal((await send("/admin/policies/history?beforeVersion=1000000000")).status, 200,
        "the HTTP cursor accepts the documented safe-integer range");
      assert.equal((await send("/admin/policies/history?beforeVersion=9007199254740992")).status, 422);
      await assert.rejects(policyService.history(9007199254740992),
        (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 422);
      assert.deepEqual({
        activeId: (await policyService.current()).versionId,
        draftRevision: (await policyService.draft())!.revision,
        versionCount: Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count),
        auditCount: Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count),
      }, stateBeforeReads, "preview and history reads never publish or mutate draft state");
      await assert.rejects(pool.query("update policy_versions set content='tampered' where id=$1", [published.versionId]), { code: "55000" });
      await assert.rejects(pool.query("delete from policy_versions where id=$1", [published.versionId]), { code: "55000" });
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action in ('policy.draft_created','policy.draft_updated')")).rows[0]!.count), 2);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action in ('policy.version_published','policy.version_activated')", [published.versionId])).rows[0]!.count), 2);
      const pointerActor = (await pool.query<{ activated_by: number }>("select activated_by from active_policy where id=1")).rows[0]!;
      assert.equal(pointerActor.activated_by, adminId);
      const publicationAudits = (await pool.query<{ actor_admin_id: number; action: string; details: { version: number; previousVersionId: string; contentSha256: string } }>(
        "select actor_admin_id,action,details from audit_events where entity_id=$1 and action in ('policy.version_published','policy.version_activated') order by action",
        [published.versionId])).rows;
      assert.deepEqual(publicationAudits.map((event) => event.action), ["policy.version_activated", "policy.version_published"]);
      for (const event of publicationAudits) {
        assert.equal(event.actor_admin_id, adminId);
        assert.equal(event.details.version, published.version);
        assert.equal(event.details.previousVersionId, activeBefore.versionId);
        assert.equal(event.details.contentSha256, publishedRow.content_sha256);
      }
      const next = await send("/admin/policies/draft", "PUT", { content: policyBundleContent("Policy after publication"), expectedRevision: 3 });
      assert.equal(next.status, 200);
      await pool.query(`create or replace function reject_test_audit() returns trigger language plpgsql as $$
        begin if new.action='policy.version_activated' then raise exception 'simulated publication audit failure'; end if; return new; end; $$`);
      await pool.query("create trigger reject_test_audit before insert on audit_events for each row execute function reject_test_audit()");
      try {
        const failed = await send("/admin/policies/publish", "POST", { expectedRevision: 4, expectedActiveVersionId: published.versionId, confirm: true });
        assert.equal(failed.status, 500);
      } finally {
        await pool.query("drop trigger reject_test_audit on audit_events");
        await pool.query("drop function reject_test_audit()");
      }
      assert.equal((await policyService.current()).versionId, published.versionId,
        "audit failure rolls back the published version and active pointer");
      assert.equal((await policyService.draft())!.revision, 4,
        "audit failure leaves the draft available for a safe retry");
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions where version_number=$1", [published.version + 1])).rows[0]!.count), 0,
        "audit failure also rolls back the history insert");
      const concurrent = await Promise.all([
        send("/admin/policies/publish", "POST", { expectedRevision: 4, expectedActiveVersionId: published.versionId, confirm: true }),
        send("/admin/policies/publish", "POST", { expectedRevision: 4, expectedActiveVersionId: published.versionId, confirm: true }),
      ]);
      assert.deepEqual(concurrent.map((response) => response.status).sort(), [201, 409],
        "two concurrent publishers create only one new version");
      const current = await policyService.current();
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions where id=$1", [current.versionId])).rows[0]!.count), 1);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where entity_id=$1 and action in ('policy.version_published','policy.version_activated')", [current.versionId])).rows[0]!.count), 2);
      const concurrentEdits = await Promise.all([
        send("/admin/policies/draft", "PUT", { content: policyBundleContent("Concurrent edit A"), expectedRevision: 5 }),
        send("/admin/policies/draft", "PUT", { content: policyBundleContent("Concurrent edit B"), expectedRevision: 5 }),
      ]);
      assert.deepEqual(concurrentEdits.map((response) => response.status).sort(), [200, 409],
        "only one editor may replace a given draft revision");
      assert.equal((await policyService.draft())!.revision, 6);
      const countBeforePagination = Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count);
      for (let index = 1; index <= 51; index += 1)
        await db.transaction((tx) => policyService.publishVersionInTransaction(tx, policyBundleContent(`Pagination policy ${index}`), adminId));
      const expectedHistory = (await pool.query<{ id: string; version_number: number }>(
        "select id,version_number from policy_versions order by version_number desc")).rows;
      assert.equal(expectedHistory.length, countBeforePagination + 51,
        "the regression fixture publishes 51 distinct new versions");
      const firstHistoryResponse = await send("/admin/policies/history");
      assert.equal(firstHistoryResponse.status, 200);
      const firstPage = ((await firstHistoryResponse.json()) as { data: { versionId: string; version: number }[] }).data;
      assert.equal(firstPage.length, 50, "history caps a page at exactly 50 rows");
      const secondHistoryResponse = await send(`/admin/policies/history?beforeVersion=${firstPage.at(-1)!.version}`);
      assert.equal(secondHistoryResponse.status, 200);
      const secondPage = ((await secondHistoryResponse.json()) as { data: { versionId: string; version: number }[] }).data;
      assert.ok(secondPage.length > 0 && secondPage.length < 50, "the cursor continues with the remaining history");
      const allPages = [...firstPage, ...secondPage];
      assert.deepEqual(allPages.map((row) => [row.versionId, row.version]),
        expectedHistory.map((row) => [row.id, row.version_number]),
        "cursor pages preserve descending order with no missing or duplicate published versions");
      assert.equal(new Set(allPages.map((row) => row.versionId)).size, expectedHistory.length);
      const unicodeDraft = await send("/admin/policies/draft", "PUT", {
        content: policyBundleWithFirstDocument("é".repeat(60_000)), expectedRevision: 6,
      });
      assert.equal(unicodeDraft.status, 200, "a valid Unicode draft fits the bounded JSON parser");
      assert.equal(((await unicodeDraft.json()) as { data: { revision: number } }).data.revision, 7);
      const escapedDraft = await send("/admin/policies/draft", "PUT", {
        content: policyBundleWithFirstDocument("\u0001".repeat(16_000)), expectedRevision: 7,
      });
      assert.equal(escapedDraft.status, 200, "the full character limit fits even when JSON escaping expands the body");
      assert.equal(((await escapedDraft.json()) as { data: { revision: number } }).data.revision, 8);
      assert.equal((await send("/admin/policies/draft", "PUT", {
        content: "x".repeat(100_001), expectedRevision: 8,
      })).status, 422, "the DTO still rejects content above 100,000 characters");
      assert.equal((await send("/admin/policies/publish", "POST", {
        padding: "x".repeat(120_000),
      })).status, 413, "unrelated JSON routes retain their smaller request-body limit");
      const credential = await app.get(AdminAuthService).authenticate({ headers, method: "PUT" });
      const draftBeforeRevocation = await policyService.draft();
      const auditBeforeRevocation = Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count);
      const activeBeforeRevocation = await policyService.current();
      const versionsBeforeRevocation = Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count);
      const revoker = await pool.connect();
      let pendingPublication!: Promise<Response>;
      await revoker.query("begin");
      try {
        await revoker.query("select id from admin_users where id=1 for update");
        pendingPublication = send("/admin/policies/publish", "POST", {
          expectedRevision: draftBeforeRevocation!.revision,
          expectedActiveVersionId: activeBeforeRevocation.versionId,
          confirm: true,
        });
        await waitForApiLock("from admin_users%for share");
        await revoker.query("update admin_sessions set revoked_at=clock_timestamp() where token_hash=$1", [tokenHash]);
        await revoker.query("commit");
      } catch (error) {
        await revoker.query("rollback");
        throw error;
      } finally {
        revoker.release();
      }
      assert.equal((await pendingPublication).status, 401,
        "a publication waiting behind session revocation rechecks authorization inside its transaction");
      await assert.rejects(policyService.saveDraft("Post-revocation edit", draftBeforeRevocation!.revision, credential),
        (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 401,
        "the mutation transaction rechecks a credential authenticated before revocation");
      assert.deepEqual(await policyService.draft(), draftBeforeRevocation);
      assert.equal(Number((await pool.query("select count(*)::int as count from audit_events where action like 'policy.%'")).rows[0]!.count), auditBeforeRevocation);
      assert.equal((await policyService.current()).versionId, activeBeforeRevocation.versionId);
      assert.equal(Number((await pool.query("select count(*)::int as count from policy_versions")).rows[0]!.count), versionsBeforeRevocation);
      assert.equal((await send("/admin/policies/draft")).status, 401,
        "a revoked session cannot read private policy drafts");

      const secondSessionToken = randomBytes(32).toString("base64url");
      const secondCsrfToken = randomBytes(32).toString("base64url");
      await pool.query(`insert into admin_sessions(admin_user_id,token_hash,csrf_token_hash,credential_version,expires_at)
        values(1,$1,$2,(select credential_version from admin_users where id=1),clock_timestamp()+interval '1 hour')`,
      [createHash("sha256").update(secondSessionToken).digest("hex"), createHash("sha256").update(secondCsrfToken).digest("hex")]);
      const secondHeaders = { ...headers, authorization: `Bearer ${secondSessionToken}`, "x-csrf-token": secondCsrfToken };
      const writerLock = await pool.connect();
      let publicationFirst!: Promise<Response>;
      let logoutAfterPublication!: Promise<{ ok: true }>;
      await writerLock.query("begin");
      try {
        await writerLock.query("select pg_advisory_xact_lock(397397)");
        publicationFirst = send("/admin/policies/publish", "POST", {
          expectedRevision: draftBeforeRevocation!.revision,
          expectedActiveVersionId: activeBeforeRevocation.versionId,
          confirm: true,
        }, secondHeaders);
        await waitForApiLock("pg_advisory_xact_lock");
        logoutAfterPublication = app.get(AdminAuthService).logout({ headers: secondHeaders, method: "POST" });
        await waitForApiLock("from admin_users where id=1 for update");
        await writerLock.query("commit");
      } catch (error) {
        await writerLock.query("rollback");
        throw error;
      } finally {
        writerLock.release();
      }
      const publicationFirstResponse = await publicationFirst;
      assert.equal(publicationFirstResponse.status, 201,
        "publication already holding session locks commits before a racing logout");
      assert.deepEqual(await logoutAfterPublication, { ok: true });
      assert.notEqual((await policyService.current()).versionId, activeBeforeRevocation.versionId);
      assert.equal((await send("/admin/policies/draft", "GET", undefined, secondHeaders)).status, 401,
        "the newly logged-out session cannot reuse its owner access");
    } finally {
      await app.close();
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
