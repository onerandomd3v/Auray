import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config as loadEnv } from "dotenv";
import { Pool } from "pg";
import { SendByteEmailSender } from "../src/providers/sendbyte.adapter.js";
import { resolveSendByteEnvPath } from "../src/providers/sendbyte-env.js";
import { NotificationsService } from "../src/notifications/notifications.service.js";

loadEnv({ path: resolveSendByteEnvPath(fileURLToPath(import.meta.url)) });

export async function dispatchSendByteOutbox(): Promise<void> {
  if (!process.env.DATABASE_URL || !process.env.SENDBYTE_API_KEY) throw new Error("DATABASE_URL and SENDBYTE_API_KEY are required.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    const service = new NotificationsService(pool, new SendByteEmailSender(process.env.SENDBYTE_API_KEY, process.env.SENDBYTE_WEBHOOK_SECRET));
    const result = await service.dispatch(Number(process.argv.find((arg) => arg.startsWith("--limit="))?.slice(8) ?? 25), process.argv.includes("--retry-failed"));
    process.stdout.write(`SendByte outbox batch complete: ${result.sent} sent, ${result.retried} scheduled for retry, ${result.failed} terminal failures, ${result.requeued} terminal failures requeued.\n`);
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void dispatchSendByteOutbox().catch(() => { process.stderr.write("SendByte outbox dispatch failed; pending messages remain available for retry.\n"); process.exitCode = 1; });
}
