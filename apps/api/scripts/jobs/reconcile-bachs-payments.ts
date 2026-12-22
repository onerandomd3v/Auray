import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../../src/database/schema.js";
import { InventoryReservationService } from "../../src/inventory/inventory-reservation.service.js";
import { BachsPaymentGateway } from "../../src/providers/bachs.adapter.js";
import { PaymentService } from "../../src/commerce/payment.service.js";
import { loadApiLocalEnv } from "../../src/config/local-env.js";

loadApiLocalEnv();

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const limit = parseLimitArgument(args);
  const recovery = parseRecoveryArguments(args);
  if (!process.env.DATABASE_URL || !process.env.BACHS_API_KEY) {
    throw new Error("DATABASE_URL and BACHS_API_KEY are required for payment reconciliation.");
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2_000, max: 4 });
  try {
    const database = drizzle(pool, { schema });
    const inventory = new InventoryReservationService(database);
    const gateway = new BachsPaymentGateway({
      apiKey: process.env.BACHS_API_KEY,
      webhookSecret: process.env.BACHS_WEBHOOK_SECRET,
      environment: process.env.BACHS_ENVIRONMENT === "production" ? "production" : "sandbox",
    });
    const payments = new PaymentService(database, inventory, gateway);
    if (recovery?.action === "adopt") {
      const result = await payments.adoptKnownSession(recovery.orderReference, recovery.sessionId, recovery.evidenceRef);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else if (recovery?.action === "retry") {
      const result = await payments.retryVerifiedNoEffect(recovery.orderReference, recovery.evidenceRef);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else if (recovery?.action === "close-no-session") {
      const result = await payments.resolveVerifiedNoSession(recovery.orderReference, recovery.evidenceRef);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      const result = await payments.reconcilePending(limit);
      const ambiguousInitiations = await payments.listAmbiguousInitiations();
      if (args.includes("--summary-only")) {
        process.stdout.write(`Bachs reconciliation batch complete: ${result.scanned} scanned, ${result.succeeded} succeeded, ${result.held} held, ${result.closed} closed, ${ambiguousInitiations.length} ambiguous initiations.\n`);
      } else {
        process.stdout.write(`${JSON.stringify({ ...result, ambiguousInitiations })}\n`);
      }
    }
  } finally {
    await pool.end();
  }
}

export type ManualRecoveryAction =
  | { action: "adopt"; orderReference: string; sessionId: string; evidenceRef: string }
  | { action: "retry"; orderReference: string; evidenceRef: string }
  | { action: "close-no-session"; orderReference: string; evidenceRef: string };

export function parseRecoveryArguments(args: string[]): ManualRecoveryAction | null {
  const value = (prefix: string) => args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
  const adoptionReference = value("--adopt-reference=");
  const adoptionSessionId = value("--session-id=");
  const confirmAdoption = args.includes("--confirm-adopt");
  const retryReference = value("--retry-reference=");
  const confirmNoEffect = args.includes("--confirm-no-effect");
  const closeNoSessionReference = value("--close-no-session-reference=");
  const confirmNoSession = args.includes("--confirm-no-session");
  const evidenceRef = value("--evidence-ref=");
  const modes = [adoptionReference || adoptionSessionId || confirmAdoption, retryReference || confirmNoEffect,
    closeNoSessionReference || confirmNoSession].filter(Boolean).length;
  if (modes > 1) throw new Error("Choose only one manual recovery action per command.");
  if (modes === 0) {
    if (evidenceRef) throw new Error("--evidence-ref requires a manual recovery action.");
    return null;
  }
  if (!evidenceRef || !/^[A-Za-z0-9_-]{1,80}$/.test(evidenceRef)) throw new Error("Manual recovery requires a safe --evidence-ref value.");
  if (adoptionReference || adoptionSessionId || confirmAdoption) {
    if (!(adoptionReference && adoptionSessionId && confirmAdoption)) throw new Error("Session adoption requires --adopt-reference, --session-id, --evidence-ref, and --confirm-adopt together.");
    return { action: "adopt", orderReference: adoptionReference, sessionId: adoptionSessionId, evidenceRef };
  }
  if (retryReference || confirmNoEffect) {
    if (!(retryReference && confirmNoEffect)) throw new Error("A verified retry requires --retry-reference, --evidence-ref, and --confirm-no-effect together.");
    return { action: "retry", orderReference: retryReference, evidenceRef };
  }
  if (!(closeNoSessionReference && confirmNoSession)) throw new Error("No-session closure requires --close-no-session-reference, --evidence-ref, and --confirm-no-session together.");
  return { action: "close-no-session", orderReference: closeNoSessionReference, evidenceRef };
}

export function parseLimitArgument(args: string[]): number {
  const options: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--limit") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("--limit requires an integer operand.");
      options.push(value);
      index += 1;
    } else if (argument.startsWith("--limit=")) {
      options.push(argument.slice("--limit=".length));
    }
  }
  if (options.length > 1) throw new Error("--limit may be supplied only once.");
  const value = options[0];
  const limit = value === undefined ? 50 : Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("--limit must be an integer from 1 to 100.");
  return limit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch(() => {
    process.stderr.write("Bachs payment reconciliation failed. Inspect application diagnostics without logging provider payloads or credentials.\n");
    process.exitCode = 1;
  });
}
