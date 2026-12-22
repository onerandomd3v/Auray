import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import type { AdminAuthService } from "../../src/admin-auth/admin-auth.service.js";
import type { CustomerAuthService } from "../../src/customer-auth/customer-auth.service.js";
import type { EmailSender } from "../../src/providers/contracts.js";

process.env.SENDBYTE_FROM ??= "Auray <orders@example.test>";

test("outbox worker sends with the persistent idempotency key and marks the provider message", async () => {
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  const pool = { query: async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values });
    if (sql.includes("with candidates")) return { rows: [{ id: "row-1", key: "cod395:order-created:1", type: "guest_order.created", recipient: "buyer@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "AUR-1", productTotalKobo: "10500" }, attempt: 1 }] };
    return { rows: [], rowCount: 1 };
  } } as unknown as Pool;
  const sent: Array<{ key: string; html: string; from: string }> = [];
  const sender = { sendTransactional: async (message) => { sent.push({ key: message.idempotencyKey, html: message.html, from: message.from }); return { providerMessageId: "msg-1" }; } } as EmailSender;
  const customerAuth = { cleanupExpiredMetadata: async () => { throw new Error("cleanup failure must not affect email dispatch"); } } as unknown as CustomerAuthService;
  const result = await new NotificationsService(pool, sender, undefined, customerAuth).dispatch(1);
  assert.deepEqual(result, { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.deepEqual(sent.map((message) => message.key), ["cod395:order-created:1"]);
  assert.deepEqual(sent.map((message) => message.from), ["Auray <orders@example.test>"]);
  assert.match(sent[0]!.html, /NGN 105\.00/);
  assert.match(queries.at(-1)!.sql, /provider_message_id/);
  assert.match(queries.at(-1)!.sql, /attempt_count=\$3/);
  assert.deepEqual(queries.at(-1)!.values, ["row-1", "msg-1", 1]);
});

test("OTP provider acceptance and durable settlement remain separate when an older fenced attempt cannot settle", async () => {
  const pool = { query: async (sql: string) => sql.includes("with candidates") ? { rows: [{
    id: "otp-row", key: "customer-auth:challenge-1", type: "customer.auth.otp", recipient: "buyer@example.test",
    senderEmail: "Auray <orders@example.test>", payload: { challengeId: "challenge-1" }, attempt: 1,
  }] } : { rows: [], rowCount: 1 } } as unknown as Pool;
  let settlement: unknown[] | undefined;
  const customerAuth = {
    createOtpMessage: async () => ({ to: "buyer@example.test", from: "Auray <orders@example.test>", subject: "Sign in", html: "Code", idempotencyKey: "customer-auth:challenge-1" }),
    finishOtpOutbox: async (...args: [string, string, number, string]) => { settlement = args; return false; },
  } as unknown as CustomerAuthService;
  const sender = { sendTransactional: async () => ({ providerMessageId: "accepted-otp-message" }) } as unknown as EmailSender;
  assert.deepEqual(await new NotificationsService(pool, sender, undefined, customerAuth).dispatch(1),
    { sent: 0, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 1, otpDurablySettled: 0, otpUnsettledAccepted: 1 },
    "the result distinguishes provider acceptance from a durable attempt-fenced settlement");
  assert.deepEqual(settlement, ["otp-row", "challenge-1", 1, "accepted-otp-message"]);
});

test("OTP settlement exception is accounted without retrying accepted mail and later notifications continue", async () => {
  const rows = [
    { id: "otp-row", key: "customer-auth:challenge-1", type: "customer.auth.otp", recipient: "buyer@example.test", senderEmail: "Auray <orders@example.test>", payload: { challengeId: "challenge-1" }, attempt: 1 },
    { id: "order-row", key: "order:created:1", type: "guest_order.created", recipient: "buyer@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "AUR-1", productTotalKobo: "10500" }, attempt: 1 },
  ];
  const queries: string[] = [];
  const pool = { query: async (sql: string) => { queries.push(sql); return sql.includes("with candidates") ? { rows } : { rows: [], rowCount: 1 }; } } as unknown as Pool;
  const customerAuth = {
    createOtpMessage: async () => ({ to: "buyer@example.test", from: "Auray <orders@example.test>", subject: "Sign in", html: "Code", idempotencyKey: "customer-auth:challenge-1" }),
    finishOtpOutbox: async () => { throw Object.assign(new Error("database detail must not be logged"), { code: "08006" }); },
  } as unknown as CustomerAuthService;
  const sent: string[] = [];
  const sender = { sendTransactional: async (message) => { sent.push(message.idempotencyKey); return { providerMessageId: `accepted-${sent.length}` }; } } as unknown as EmailSender;

  assert.deepEqual(await new NotificationsService(pool, sender, undefined, customerAuth).dispatch(2),
    { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 1, otpDurablySettled: 0, otpUnsettledAccepted: 1 });
  assert.deepEqual(sent, ["customer-auth:challenge-1", "order:created:1"], "accepted OTP is not retried and the later order notice still sends");
  assert.equal(queries.some((sql) => sql.includes("last_error_code") && sql.includes("available_at")), false, "settlement failure never uses provider retry handling");
});

test("provider outage releases the lease and schedules exponential retry without throwing", async () => {
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  let ownerAddressLockHeld = false;
  const client = { query: async (sql: string) => {
    if (sql.includes("pg_advisory_lock")) { ownerAddressLockHeld = true; return { rows: [] }; }
    if (sql.includes("pg_advisory_unlock")) { ownerAddressLockHeld = false; return { rows: [{ pg_advisory_unlock: true }] }; }
    if (sql.includes("select email from admin_users")) return { rows: [{ email: "owner@example.test" }] };
    if (sql.includes("select id from email_outbox")) return { rows: [{ id: "row-2" }] };
    return { rows: [], rowCount: 1 };
  }, release: () => {} };
  const pool = { query: async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values });
    if (sql.includes("with candidates")) return { rows: [{ id: "row-2", key: "cod477:owner-order-paid:order-2", type: "admin_order.paid", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "AUR-2" }, attempt: 3 }] };
    return { rows: [], rowCount: 1 };
  }, connect: async () => client } as unknown as Pool;
  const originalAdminOrigin = process.env.ADMIN_AUTH_ORIGIN;
  process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.test";
  const sender = { sendTransactional: async () => { assert.equal(ownerAddressLockHeld, true); throw new Error("offline"); } } as unknown as EmailSender;
  try {
    assert.deepEqual(await new NotificationsService(pool, sender).dispatch(1), { sent: 0, retried: 1, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  } finally {
    if (originalAdminOrigin === undefined) delete process.env.ADMIN_AUTH_ORIGIN;
    else process.env.ADMIN_AUTH_ORIGIN = originalAdminOrigin;
  }
  assert.equal(ownerAddressLockHeld, false, "provider failure releases the session lock");
  assert.match(queries.at(-1)!.sql, /status='pending'/);
  assert.match(queries.at(-1)!.sql, /attempt_count=\$4/);
  assert.deepEqual(queries.at(-1)!.values, ["row-2", 60, "provider_unavailable", 3]);
});

test("missing verified sender configuration stops as a visible terminal outbox failure", async () => {
  const originalFrom = process.env.SENDBYTE_FROM;
  delete process.env.SENDBYTE_FROM;
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  const pool = { query: async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values });
    return sql.includes("with candidates") ? { rows: [{ id: "row-config", key: "key-config", type: "guest_order.created", recipient: "buyer@example.test", senderEmail: null, payload: {}, attempt: 1 }] } : { rows: [], rowCount: 1 };
  } } as unknown as Pool;
  const sender = { sendTransactional: async () => { throw new Error("must not call provider without configured sender"); } } as unknown as EmailSender;
  try {
    assert.deepEqual(await new NotificationsService(pool, sender).dispatch(1), { sent: 0, retried: 0, failed: 1, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
    assert.match(queries.at(-1)!.sql, /status='failed'/);
    assert.deepEqual(queries.at(-1)!.values, ["row-config", "configuration", 1]);
  } finally {
    if (originalFrom === undefined) delete process.env.SENDBYTE_FROM; else process.env.SENDBYTE_FROM = originalFrom;
  }
});

test("operator retry requeues terminal failures before claiming the next batch", async () => {
  const queries: string[] = [];
  const pool = { query: async (sql: string) => {
    queries.push(sql);
    if (sql.startsWith("update email_outbox set status='pending'")) return { rowCount: 1, rows: [] };
    if (sql.includes("with candidates")) return { rowCount: 1, rows: [{ id: "row-retry", key: "key-retry", type: "guest_order.created", recipient: "buyer@example.test", senderEmail: "Auray <orders@example.test>", payload: {}, attempt: 2 }] };
    return { rowCount: 1, rows: [] };
  } } as unknown as Pool;
  const sender = { sendTransactional: async () => ({ providerMessageId: "msg-retry" }) } as unknown as EmailSender;
  const result = await new NotificationsService(pool, sender).dispatch(1, true);
  assert.deepEqual(result, { sent: 1, retried: 0, failed: 0, requeued: 1, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.match(queries[0]!, /where status='failed' and event_type <> 'customer\.auth\.otp'/);
  assert.match(queries[1]!, /with candidates/);
});

test("a retried outbox item recovers with the same idempotency key", async () => {
  let claimCount = 0;
  const sql: string[] = [];
  const pool = { query: async (statement: string) => {
    sql.push(statement);
    if (statement.includes("with candidates")) {
      claimCount++;
      return { rows: [{ id: "row-4", key: "stable-retry-key", type: "guest_order.created", recipient: "buyer@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "AUR-4", productTotalKobo: "9007199254740991" }, attempt: claimCount }] };
    }
    return { rows: [], rowCount: 1 };
  } } as unknown as Pool;
  let sends = 0;
  const keys: string[] = [];
  const fromAddresses: string[] = [];
  let lastHtml = "";
  const originalFrom = process.env.SENDBYTE_FROM;
  const sender = { sendTransactional: async (message) => {
    sends++; keys.push(message.idempotencyKey);
    fromAddresses.push(message.from);
    lastHtml = message.html;
    if (sends === 1) throw new Error("temporary outage");
    return { providerMessageId: "msg-recovered" };
  } } as EmailSender;
  const service = new NotificationsService(pool, sender);
  try {
    assert.deepEqual(await service.dispatch(1), { sent: 0, retried: 1, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
    process.env.SENDBYTE_FROM = "Auray <new-sender@example.test>";
    assert.deepEqual(await service.dispatch(1), { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  } finally {
    if (originalFrom === undefined) delete process.env.SENDBYTE_FROM; else process.env.SENDBYTE_FROM = originalFrom;
  }
  assert.deepEqual(keys, ["stable-retry-key", "stable-retry-key"]);
  assert.deepEqual(fromAddresses, ["Auray <orders@example.test>", "Auray <orders@example.test>"]);
  assert.match(lastHtml, /NGN 90,071,992,547,409\.91/);
  assert.equal(claimCount, 2);
  assert.match(sql[0]!, /claimed_until < clock_timestamp\(\)/);
});

test("a stale worker cannot complete a row reclaimed by a newer attempt", async () => {
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  const pool = { query: async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values });
    if (sql.includes("with candidates")) return { rows: [{ id: "row-stale", key: "stable-key", type: "guest_order.created", recipient: "buyer@example.test", senderEmail: "Auray <orders@example.test>", payload: {}, attempt: 2 }] };
    return { rows: [], rowCount: 0 };
  } } as unknown as Pool;
  const sender = { sendTransactional: async () => ({ providerMessageId: "msg-stale" }) } as unknown as EmailSender;
  assert.deepEqual(await new NotificationsService(pool, sender).dispatch(1), { sent: 0, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.match(queries.at(-1)!.sql, /status='processing' and attempt_count=\$3/);
  assert.deepEqual(queries.at(-1)!.values, ["row-stale", "msg-stale", 2]);
});

test("order status notifications include the current fulfilment stage", async () => {
  const pool = { query: async (sql: string) => sql.includes("with candidates")
    ? { rows: [{ id: "row-status", key: "status-key", type: "guest_order.status", recipient: "buyer@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "AUR-5", orderStatus: "paid", fulfilmentStatus: "dispatched" }, attempt: 1 }] }
    : { rows: [], rowCount: 1 } } as unknown as Pool;
  let html = "";
  const sender = { sendTransactional: async (message) => { html = message.html; return { providerMessageId: "msg-status" }; } } as EmailSender;
  await new NotificationsService(pool, sender).dispatch(1);
  assert.match(html, /Order status: paid/);
  assert.match(html, /Fulfilment status: dispatched/);
});

test("owner paid-order email uses the configured admin detail link and verified payment details", async () => {
  const originalAdminOrigin = process.env.ADMIN_AUTH_ORIGIN;
  process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.test";
  let ownerAddressLockHeld = false;
  const transactionCommands: string[] = [];
  const client = { query: async (sql: string) => {
    if (["begin", "commit", "rollback"].includes(sql)) transactionCommands.push(sql);
    if (sql.includes("pg_advisory_lock")) { ownerAddressLockHeld = true; return { rows: [] }; }
    if (sql.includes("pg_advisory_unlock")) { ownerAddressLockHeld = false; return { rows: [{ pg_advisory_unlock: true }] }; }
    if (sql.includes("select email from admin_users")) return { rows: [{ email: "owner@example.test" }] };
    if (sql.includes("select id from email_outbox")) return { rows: [{ id: "row-owner-paid" }] };
    return { rows: [], rowCount: 1 };
  }, release: () => {} };
  const pool = { connect: async () => client, query: async (sql: string) => sql.includes("with candidates")
    ? { rows: [{ id: "row-owner-paid", key: "cod477:owner-order-paid:order-1", type: "admin_order.paid", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: {
      orderReference: "ARY-123", customerName: "Amina <script>", productTotalKobo: "12500", purchasedItemCount: 3, orderDate: "2026-12-14T10:30:00.000Z",
    }, attempt: 1 }] }
    : { rows: [], rowCount: 1 } } as unknown as Pool;
  let sentMessage: { to: string; subject: string; html: string; idempotencyKey: string } | undefined;
  let sentWhileOwnerLocked = false;
  const sender = { sendTransactional: async (message) => { sentWhileOwnerLocked = ownerAddressLockHeld; sentMessage = message; return { providerMessageId: "msg-owner-paid" }; } } as EmailSender;
  try {
    assert.deepEqual(await new NotificationsService(pool, sender).dispatch(1), { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  } finally {
    if (originalAdminOrigin === undefined) delete process.env.ADMIN_AUTH_ORIGIN;
    else process.env.ADMIN_AUTH_ORIGIN = originalAdminOrigin;
  }
  assert.ok(sentMessage);
  assert.equal(sentMessage.to, "owner@example.test");
  assert.equal(sentMessage.subject, "New paid order — ARY-123");
  assert.equal(sentMessage.idempotencyKey, "cod477:owner-order-paid:order-1");
  assert.equal(sentWhileOwnerLocked, true, "owner email changes serialize against an in-flight notification send");
  assert.equal(ownerAddressLockHeld, false, "the session advisory lock is released after dispatch");
  assert.deepEqual(transactionCommands, [], "SendByte delivery does not hold a database transaction open");
  assert.match(sentMessage.html, /Product payment has been verified/);
  assert.match(sentMessage.html, /NGN 125\.00/);
  assert.match(sentMessage.html, /Purchased items:<\/strong> 3/);
  assert.match(sentMessage.html, /Amina &lt;script&gt;/);
  assert.match(sentMessage.html, /https:\/\/admin\.example\.test\/orders\/ARY-123/);
  assert.doesNotMatch(sentMessage.html, /guestAccessToken|receiptToken|payment credentials/i);
});

test("owner lock acquisition failure discards the uncertain database connection", async () => {
  let releaseArgument: unknown;
  const client = {
    query: async (sql: string) => {
      if (sql.includes("pg_advisory_lock")) throw new Error("connection lost while acquiring owner lock");
      return { rows: [], rowCount: 1 };
    },
    release: (error?: unknown) => { releaseArgument = error; },
  };
  const pool = { query: async (sql: string) => sql.includes("with candidates")
    ? { rows: [{ id: "row-lock-acquire", key: "lock-acquire-key", type: "admin_order.paid", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "ARY-4" }, attempt: 1 }] }
    : { rows: [], rowCount: 1 }, connect: async () => client } as unknown as Pool;
  const sender = { sendTransactional: async () => { assert.fail("must not send without an acquired owner lock"); } } as unknown as EmailSender;
  const result = await new NotificationsService(pool, sender).dispatch(1);
  assert.deepEqual(result, { sent: 0, retried: 1, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.equal(releaseArgument, true, "pg-pool receives its destroy flag when lock acquisition is uncertain");
});

test("owner unlock failure discards the connection after recording provider acceptance", async () => {
  const originalAdminOrigin = process.env.ADMIN_AUTH_ORIGIN;
  process.env.ADMIN_AUTH_ORIGIN = "https://admin.example.test";
  let releaseArgument: unknown;
  const client = {
    query: async (sql: string) => {
      if (sql.includes("pg_advisory_lock")) return { rows: [] };
      if (sql.includes("pg_advisory_unlock")) throw new Error("connection lost while releasing owner lock");
      if (sql.includes("select email from admin_users")) return { rows: [{ email: "owner@example.test" }] };
      if (sql.includes("select id from email_outbox")) return { rows: [{ id: "row-lock-release" }] };
      if (sql.includes("set status='sent'")) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release: (error?: unknown) => { releaseArgument = error; },
  };
  const pool = { query: async (sql: string) => sql.includes("with candidates")
    ? { rows: [{ id: "row-lock-release", key: "lock-release-key", type: "admin_order.paid", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "ARY-5" }, attempt: 1 }] }
    : { rows: [], rowCount: 0 }, connect: async () => client } as unknown as Pool;
  let sends = 0;
  const sender = { sendTransactional: async () => { sends++; return { providerMessageId: "accepted-before-unlock-error" }; } } as EmailSender;
  try {
    const result = await new NotificationsService(pool, sender).dispatch(1);
    assert.deepEqual(result, { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  } finally {
    if (originalAdminOrigin === undefined) delete process.env.ADMIN_AUTH_ORIGIN;
    else process.env.ADMIN_AUTH_ORIGIN = originalAdminOrigin;
  }
  assert.equal(sends, 1, "the message was accepted before cleanup failed");
  assert.equal(releaseArgument, true, "pg-pool receives its destroy flag when lock release is uncertain");
});

test("owner paid-order notification is cancelled after the login email changes", async () => {
  const queries: string[] = [];
  let outboxStatus = "processing";
  const client = { query: async (sql: string) => {
    queries.push(sql);
    if (sql.includes("pg_advisory_unlock")) return { rows: [{ pg_advisory_unlock: true }] };
    if (sql.includes("pg_advisory_lock")) return { rows: [] };
    if (sql.includes("select email from admin_users")) return { rows: [{ email: "new-owner@example.test" }] };
    if (sql.includes("select id from email_outbox")) return { rows: [{ id: "row-stale-owner" }] };
    if (sql.includes("set status='cancelled'")) { outboxStatus = "cancelled"; return { rows: [], rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  }, release: () => {} };
  const pool = { connect: async () => client, query: async (sql: string) => sql.includes("with candidates")
    ? { rows: [{ id: "row-stale-owner", key: "cod477:owner-order-paid:order-stale", type: "admin_order.paid", recipient: "old-owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "ARY-2" }, attempt: 1 }] }
    : { rows: [], rowCount: 1 } } as unknown as Pool;
  let sends = 0;
  const sender = { sendTransactional: async () => { sends++; return { providerMessageId: "must-not-send" }; } } as unknown as EmailSender;
  assert.deepEqual(await new NotificationsService(pool, sender).dispatch(1), { sent: 0, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.equal(outboxStatus, "cancelled");
  assert.equal(sends, 0);
  assert.ok(queries.includes("select pg_advisory_lock(477,1)"));
  assert.ok(queries.includes("select pg_advisory_unlock(477,1)"));
});

test("missing or invalid admin origin fails the owner notice visibly without sending a broken link", async () => {
  const originalAdminOrigin = process.env.ADMIN_AUTH_ORIGIN;
  const originalNodeEnv = process.env.NODE_ENV;
  try {
    for (const invalidOrigin of [undefined, "https://admin.example.test/path", "http://admin.example.test"]) {
      if (invalidOrigin === undefined) delete process.env.ADMIN_AUTH_ORIGIN;
      else process.env.ADMIN_AUTH_ORIGIN = invalidOrigin;
      process.env.NODE_ENV = "production";
    let failureCode: string | undefined;
    const client = { query: async (sql: string) => {
      if (sql.includes("pg_advisory_unlock")) return { rows: [{ pg_advisory_unlock: true }] };
      if (sql.includes("pg_advisory_lock")) return { rows: [] };
      if (sql.includes("select email from admin_users")) return { rows: [{ email: "owner@example.test" }] };
      if (sql.includes("select id from email_outbox")) return { rows: [{ id: "row-invalid-origin" }] };
      return { rows: [], rowCount: 1 };
    }, release: () => {} };
    const pool = { connect: async () => client, query: async (sql: string, values?: unknown[]) => {
      if (sql.includes("with candidates")) return { rows: [{ id: "row-invalid-origin", key: "cod477:invalid-origin", type: "admin_order.paid", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { orderReference: "ARY-3" }, attempt: 1 }] };
      if (sql.includes("set status='failed'")) failureCode = values?.[1] as string;
      return { rows: [], rowCount: 1 };
    } } as unknown as Pool;
    let sends = 0;
    const sender = { sendTransactional: async () => { sends++; return { providerMessageId: "must-not-send" }; } } as unknown as EmailSender;
    assert.deepEqual(await new NotificationsService(pool, sender).dispatch(1), { sent: 0, retried: 0, failed: 1, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
    assert.equal(failureCode, "admin_origin_invalid");
      assert.equal(sends, 0);
    }
  } finally {
    if (originalAdminOrigin === undefined) delete process.env.ADMIN_AUTH_ORIGIN;
    else process.env.ADMIN_AUTH_ORIGIN = originalAdminOrigin;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});

test("account security challenge mail is resolved from an active challenge and keeps the bearer token in the fragment", async () => {
  const queries: string[] = [];
  const pool = { query: async (sql: string) => { queries.push(sql); return sql.includes("with candidates")
    ? { rows: [{ id: "row-security", key: "security-key", type: "admin.account_security.password_reset_requested", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { challengeId: "challenge-id" }, attempt: 1 }] }
    : { rows: [], rowCount: 1 }; } } as unknown as Pool;
  let sentMessage: { to: string; subject: string; html: string } | undefined;
  const sender = { sendTransactional: async (message) => { sentMessage = message; return { providerMessageId: "msg-security" }; } } as unknown as EmailSender;
  const auth = { resolveAccountSecurityEmail: async () => ({ recipient: "owner@example.test", subject: "Reset your Auray Admin password", html: '<p><a href="https://admin.example.test/reset-password#token=secret-token">Continue</a></p>' }) } as unknown as AdminAuthService;
  assert.deepEqual(await new NotificationsService(pool, sender, auth).dispatch(1), { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.equal(sentMessage?.to, "owner@example.test");
  assert.match(sentMessage?.html ?? "", /#token=secret-token/);
  assert.ok(queries.some((sql) => sql.includes("where id=$1 and status='processing' and attempt_count=$3")),
    "normal completion retains the dispatch attempt fence");
});

test("outbox worker cancels stale account security challenge mail without sending it", async () => {
  const queries: string[] = [];
  const pool = { query: async (sql: string) => { queries.push(sql); return sql.includes("with candidates")
    ? { rows: [{ id: "row-stale-security", key: "security-key", type: "admin.account_security.email_verification_requested", recipient: "new@example.test", senderEmail: "Auray <orders@example.test>", payload: { challengeId: "stale-id" }, attempt: 1 }] }
    : { rows: [], rowCount: 1 }; } } as unknown as Pool;
  let sends = 0;
  const sender = { sendTransactional: async () => { sends++; return { providerMessageId: "unused" }; } } as unknown as EmailSender;
  const auth = { resolveAccountSecurityEmail: async () => null } as unknown as AdminAuthService;
  assert.deepEqual(await new NotificationsService(pool, sender, auth).dispatch(1), { sent: 0, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.equal(sends, 0);
  assert.match(queries.at(-1)!, /status='cancelled'/);
});

test("challenge revocation during SendByte delivery keeps cancellation, provider tracking and webhook matching", async () => {
  let status: "processing" | "cancelled" | "sent" = "processing";
  let attemptCount = 4;
  let providerMessageId: string | null = null;
  let deliveryStatus = "queued";
  let sends = 0;
  let acceptedEvent = false;
  let releaseProvider!: () => void;
  let providerEntered!: () => void;
  const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });
  const enteredGate = new Promise<void>((resolve) => { providerEntered = resolve; });
  const sql: string[] = [];
  const row = { id: "row-revoked-in-flight", key: "stable-challenge-key", type: "admin.account_security.email_verification_requested", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { challengeId: "challenge-in-flight" }, attempt: 4 };
  const client = {
    query: async (statement: string, values?: unknown[]) => {
      if (statement === "begin" || statement === "commit" || statement === "rollback") return { rows: [] };
      if (statement.includes("select id from email_outbox where provider_message_id=$1")) return { rows: providerMessageId ? [{ id: row.id }] : [] };
      if (statement.includes("insert into email_delivery_events")) {
        if (acceptedEvent) return { rows: [] };
        acceptedEvent = true;
        return { rows: [{ id: "event-1" }] };
      }
      if (statement.includes("update email_outbox set delivery_status=case")) {
        if (!["delivered", "bounced", "complained"].includes(deliveryStatus)) deliveryStatus = String(values?.[1]);
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const pool = {
    query: async (statement: string, values?: unknown[]) => {
      sql.push(statement);
      if (statement.includes("with candidates")) {
        const claimPredicate = statement.match(/where available_at[\s\S]*?order by available_at/)?.[0] ?? "";
        const claimStatuses = [...claimPredicate.matchAll(/status\s*=\s*'([^']+)'/g)].map((match) => match[1]);
        assert.deepEqual(claimStatuses, ["pending", "processing"], "the database claim predicate includes only pending and expired processing rows");
        const claimCanSelectCancelled = claimStatuses.includes("cancelled");
        if ((status === "cancelled" && !claimCanSelectCancelled) || status === "sent") return { rows: [] };
        status = "processing";
        attemptCount += 1;
        return { rows: [row] };
      }
      if (statement.includes("set status='sent'")) {
        assert.deepEqual(values, [row.id, "provider-accepted-message", row.attempt]);
        if (status === "processing" && attemptCount === row.attempt) {
          status = "sent";
          providerMessageId = String(values?.[1]);
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("where id=$1 and status='cancelled'")) {
        assert.deepEqual(values, [row.id, "provider-accepted-message"]);
        assert.match(statement, /provider_message_id=coalesce\(provider_message_id,\$2\)/,
          "an already recorded provider message ID is not overwritten");
        assert.match(statement, /delivery_status=case when delivery_status='queued' then 'sent' else delivery_status end/,
          "provider acceptance marks queued mail sent without overwriting a later delivery state");
        if (status === "cancelled") {
          providerMessageId ??= String(values?.[1]);
          if (deliveryStatus === "queued") deliveryStatus = "sent";
          return { rowCount: 1, rows: [] };
        }
      }
      return { rowCount: 1, rows: [] };
    },
    connect: async () => client,
  } as unknown as Pool;
  const sender = { sendTransactional: async () => { sends += 1; providerEntered(); await providerGate; return { providerMessageId: "provider-accepted-message" }; } } as unknown as EmailSender;
  const auth = { resolveAccountSecurityEmail: async () => ({ recipient: row.recipient, subject: "Verify your login email", html: "opaque link" }) } as unknown as AdminAuthService;
  const service = new NotificationsService(pool, sender, auth);
  const inFlight = service.dispatch(1);
  await enteredGate;
  attemptCount += 1; // A later worker reclaimed the lease before challenge revocation.
  status = "cancelled"; // Challenge revocation races while the older SendByte send is still in flight.
  releaseProvider();

  assert.deepEqual(await inFlight, { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.equal(status, "cancelled", "provider acceptance does not reactivate a revoked challenge row");
  assert.equal(providerMessageId, "provider-accepted-message", "provider message ID remains available for delivery tracking");
  assert.equal(deliveryStatus, "sent", "provider acceptance advances queued delivery status while dispatch stays cancelled");
  assert.match(sql.at(-2)!, /status='processing' and attempt_count=\$3/);
  assert.match(sql.at(-1)!, /where id=\$1 and status='cancelled'/);
  assert.deepEqual(await service.recordDelivery({ eventId: "sendbyte-event-1", providerMessageId, status: "delivered", retryable: false }), { duplicate: false, matched: true });
  assert.equal(deliveryStatus, "delivered", "a later webhook updates the sent message to delivered");
  assert.deepEqual(await service.recordDelivery({ eventId: "sendbyte-event-1", providerMessageId, status: "delivered", retryable: false }), { duplicate: true, matched: true });
  const attemptsBeforeCancelledDispatch = attemptCount;
  assert.deepEqual(await service.dispatch(1), { sent: 0, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.equal(attemptCount, attemptsBeforeCancelledDispatch, "the real claim predicate leaves a cancelled row's dispatch attempt unchanged");
  assert.equal(sends, 1, "a cancelled challenge email is never dispatched again");
});

test("late acceptance preserves an existing provider ID and later delivery outcome", async () => {
  let status: "processing" | "cancelled" = "processing";
  let attemptCount = 9;
  let providerMessageId: string | null = "already-matched-provider-message";
  let deliveryStatus = "delivered";
  let sends = 0;
  let releaseProvider!: () => void;
  let providerEntered!: () => void;
  const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });
  const enteredGate = new Promise<void>((resolve) => { providerEntered = resolve; });
  const row = { id: "row-late-acceptance", key: "stable-late-key", type: "admin.account_security.email_verification_requested", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { challengeId: "challenge-late" }, attempt: 9 };
  const client = { query: async () => ({ rows: [] }), release() {} };
  const pool = {
    query: async (statement: string, values?: unknown[]) => {
      if (statement.includes("with candidates")) {
        if (status === "cancelled") return { rows: [] };
        return { rows: [row] };
      }
      if (statement.includes("set status='sent'")) return { rowCount: 0, rows: [] };
      if (statement.includes("where id=$1 and status='cancelled'")) {
        assert.match(statement, /provider_message_id=coalesce\(provider_message_id,\$2\)/);
        assert.match(statement, /delivery_status=case when delivery_status='queued' then 'sent' else delivery_status end/);
        providerMessageId ??= String(values?.[1]);
        if (deliveryStatus === "queued") deliveryStatus = "sent";
        return { rowCount: 1, rows: [] };
      }
      return { rows: [], rowCount: 1 };
    },
    connect: async () => client,
  } as unknown as Pool;
  const sender = { sendTransactional: async () => { sends += 1; providerEntered(); await providerGate; return { providerMessageId: "late-provider-message" }; } } as unknown as EmailSender;
  const auth = { resolveAccountSecurityEmail: async () => ({ recipient: row.recipient, subject: "Verify your login email", html: "opaque link" }) } as unknown as AdminAuthService;
  const service = new NotificationsService(pool, sender, auth);
  const inFlight = service.dispatch(1);
  await enteredGate;
  attemptCount += 1;
  status = "cancelled";
  releaseProvider();

  assert.deepEqual(await inFlight, { sent: 1, retried: 0, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.equal(status, "cancelled");
  assert.equal(providerMessageId, "already-matched-provider-message", "late acceptance does not replace the mapped provider ID");
  assert.equal(deliveryStatus, "delivered", "late acceptance does not overwrite a delivery webhook outcome");
  assert.equal(attemptCount, 10, "late acceptance does not change the newer dispatch attempt");
  assert.equal(sends, 1);
});

test("temporary SendByte failure retries a valid account security email with its stable outbox key", async () => {
  const updates: Array<{ sql: string; values?: unknown[] }> = [];
  const pool = { query: async (sql: string, values?: unknown[]) => {
    if (sql.includes("with candidates")) return { rows: [{ id: "row-security-retry", key: "stable-security-key", type: "admin.account_security.password_reset_requested", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { challengeId: "challenge-retry" }, attempt: 2 }] };
    updates.push({ sql, values });
    return { rows: [], rowCount: 1 };
  } } as unknown as Pool;
  const auth = { resolveAccountSecurityEmail: async () => ({ recipient: "owner@example.test", subject: "Reset your Auray Admin password", html: "<p>opaque bearer link</p>" }) } as unknown as AdminAuthService;
  const sender = { sendTransactional: async (message) => {
    assert.equal(message.idempotencyKey, "stable-security-key");
    throw new Error("temporary SendByte outage");
  } } as unknown as EmailSender;
  assert.deepEqual(await new NotificationsService(pool, sender, auth).dispatch(1), { sent: 0, retried: 1, failed: 0, requeued: 0, otpProviderAccepted: 0, otpDurablySettled: 0, otpUnsettledAccepted: 0 });
  assert.match(updates.at(-1)!.sql, /status='pending'/);
  assert.deepEqual(updates.at(-1)!.values, ["row-security-retry", 30, "provider_unavailable", 2]);
});

test("security notifications use fixed copy without credentials or caller supplied payload", async () => {
  const pool = { query: async (sql: string) => {
    return sql.includes("with candidates")
      ? { rows: [{ id: "row-alert", key: "alert-key", type: "admin.account_security.password_changed", recipient: "owner@example.test", senderEmail: "Auray <orders@example.test>", payload: { password: "must-not-appear", token: "secret" }, attempt: 1 }] }
      : { rows: [], rowCount: 1 };
  } } as unknown as Pool;
  let html = "";
  const sender = { sendTransactional: async (message) => { html = message.html; return { providerMessageId: "msg-alert" }; } } as unknown as EmailSender;
  await new NotificationsService(pool, sender).dispatch(1);
  assert.match(html, /password for your Auray Admin account was changed/i);
  assert.doesNotMatch(html, /must-not-appear|secret/);
});

test("delivery webhook event duplicate is idempotent and never overwrites a prior event", async () => {
  let inserts = 0;
  const client = { query: async (sql: string) => {
    if (sql === "begin" || sql === "commit" || sql === "rollback") return { rows: [] };
    if (sql.includes("select id from email_outbox")) return { rows: [{ id: "row-3" }] };
    if (sql.includes("insert into email_delivery_events")) { inserts++; return { rows: [] }; }
    return { rows: [] };
  }, release() {} };
  const pool = { connect: async () => client } as unknown as Pool;
  const service = new NotificationsService(pool, {} as EmailSender);
  const result = await service.recordDelivery({ eventId: "evt-1", providerMessageId: "msg-1", status: "delivered", retryable: false });
  assert.deepEqual(result, { duplicate: true, matched: true });
  assert.equal(inserts, 1);
});

test("a complaint can supersede delivery while later delivered replays stay suppressed", async () => {
  let updateSql = "";
  const client = { query: async (sql: string) => {
    if (sql === "begin" || sql === "commit" || sql === "rollback") return { rows: [] };
    if (sql.includes("select id from email_outbox")) return { rows: [{ id: "row-delivery" }] };
    if (sql.includes("insert into email_delivery_events")) return { rows: [{ id: "event-new" }] };
    if (sql.includes("update email_outbox set delivery_status")) { updateSql = sql; return { rows: [], rowCount: 1 }; }
    return { rows: [] };
  }, release() {} };
  const pool = { connect: async () => client } as unknown as Pool;
  const service = new NotificationsService(pool, {} as EmailSender);
  const result = await service.recordDelivery({ eventId: "evt-complaint", providerMessageId: "msg-1", status: "complained", retryable: false });
  assert.deepEqual(result, { duplicate: false, matched: true });
  assert.match(updateSql, /when \$2='complained' and delivery_status='delivered' then 'complained'/);
  assert.match(updateSql, /when delivery_status in \('delivered','bounced','complained'\) then delivery_status/);
});
