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
  if (!process.env.DATABASE_URL || !process.env.BACHS_API_KEY) {
    throw new Error("DATABASE_URL and BACHS_API_KEY are required for payment reconciliation.");
  }
  const limitArg = process.argv.find((arg) => arg.startsWith("--limit="))?.slice("--limit=".length);
  const limit = limitArg === undefined ? 50 : Number(limitArg);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("--limit must be an integer from 1 to 100.");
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch(() => {
    process.stderr.write("Bachs payment reconciliation failed. Inspect application diagnostics without logging provider payloads or credentials.\n");
    process.exitCode = 1;
  });
}
