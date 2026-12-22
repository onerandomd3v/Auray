import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { loadApiLocalEnv } from "../../src/config/local-env.js";
import { CustomerAuthService } from "../../src/customer-auth/customer-auth.service.js";

loadApiLocalEnv();

export async function cleanupCustomerAuthMetadata(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2_000, statement_timeout: 10_000, max: 1 });
  try {
    const counts = await new CustomerAuthService(pool, process.env).cleanupExpiredMetadata();
    process.stdout.write(`Customer authentication cleanup batch complete: ${JSON.stringify(counts)}.\n`);
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void cleanupCustomerAuthMetadata().catch(() => { process.stderr.write("Customer authentication cleanup failed; retained metadata remains eligible for the next bounded run.\n"); process.exitCode = 1; });
}
