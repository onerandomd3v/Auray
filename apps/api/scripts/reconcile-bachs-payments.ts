import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config as loadEnv } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../src/database/schema.js";
import { InventoryReservationService } from "../src/inventory/inventory-reservation.service.js";
import { BachsPaymentGateway } from "../src/providers/bachs.adapter.js";
import { PaymentService } from "../src/commerce/payment.service.js";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(scriptDirectory, "../.env.local") });
loadEnv({ path: resolve(scriptDirectory, "../../../.env.local") });

async function main(): Promise<void> {
  const limit = parseLimitArgument(process.argv.slice(2));
  if (!process.env.DATABASE_URL || !process.env.BACHS_API_KEY) {
    throw new Error("DATABASE_URL and BACHS_API_KEY are required for payment reconciliation.");
  }
  const adoptionReference = process.argv.find((arg) => arg.startsWith("--adopt-reference="))?.slice("--adopt-reference=".length);
  const adoptionSessionId = process.argv.find((arg) => arg.startsWith("--session-id="))?.slice("--session-id=".length);
  const confirmAdoption = process.argv.includes("--confirm-adopt");
  if ((adoptionReference || adoptionSessionId || confirmAdoption) && !(adoptionReference && adoptionSessionId && confirmAdoption)) {
    throw new Error("Manual session adoption requires --adopt-reference, --session-id, and --confirm-adopt together.");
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
    if (adoptionReference && adoptionSessionId) {
      const result = await payments.adoptKnownSession(adoptionReference, adoptionSessionId);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      const result = await payments.reconcilePending(limit);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } finally {
    await pool.end();
  }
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
