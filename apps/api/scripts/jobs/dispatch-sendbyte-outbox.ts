import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { SendByteEmailSender } from "../../src/providers/sendbyte.adapter.js";
import { loadApiLocalEnv } from "../../src/config/local-env.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import { AdminAuthService } from "../../src/admin-auth/admin-auth.service.js";
import { CustomerAuthService } from "../../src/customer-auth/customer-auth.service.js";

loadApiLocalEnv();

export async function dispatchSendByteOutbox(): Promise<void> {
  if (!process.env.DATABASE_URL || !process.env.SENDBYTE_API_KEY) throw new Error("DATABASE_URL and SENDBYTE_API_KEY are required.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2_000, max: 2 });
  try {
    const sender = new SendByteEmailSender(process.env.SENDBYTE_API_KEY, process.env.SENDBYTE_WEBHOOK_SECRET);
    const service = new NotificationsService(pool, sender, new AdminAuthService(pool, process.env), new CustomerAuthService(pool, process.env));
    const result = await service.dispatch(Number(process.argv.find((arg) => arg.startsWith("--limit="))?.slice(8) ?? 25), process.argv.includes("--retry-failed"));
    process.stdout.write(`SendByte outbox batch complete: ${result.sent} durably settled, ${result.retried} scheduled for retry, ${result.failed} terminal failures, ${result.requeued} eligible failed notifications requeued, ${result.otpProviderAccepted} OTPs accepted by SendByte, ${result.otpDurablySettled} OTPs durably settled, ${result.otpUnsettledAccepted} accepted OTPs awaiting settlement recovery.\n`);
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void dispatchSendByteOutbox().catch(() => { process.stderr.write("SendByte outbox dispatch failed; pending messages remain available for retry.\n"); process.exitCode = 1; });
}
