import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../../src/database/schema.js";
import { ProductMediaService } from "../../src/catalogue/product-media.service.js";
import { R2ObjectStorage } from "../../src/providers/r2.adapter.js";
import { loadApiLocalEnv } from "../../src/config/local-env.js";

loadApiLocalEnv();

async function main(): Promise<void> {
  const limitArg = process.argv.slice(2).find((arg) => arg.startsWith("--limit="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("--limit must be an integer from 1 to 500.");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for product media reconciliation.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2_000, max: 2 });
  try {
    const service = new ProductMediaService(drizzle(pool, { schema }), new R2ObjectStorage({ endpoint: process.env.R2_ENDPOINT, bucket: process.env.R2_BUCKET, accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }));
    process.stdout.write(`${JSON.stringify(await service.reconcilePending(limit))}\n`);
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => { process.stderr.write(`${error instanceof Error ? error.message : "Product media reconciliation failed."}\n`); process.exitCode = 1; });
}
