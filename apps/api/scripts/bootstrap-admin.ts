import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { Pool } from "pg";
import { hashInitialPassword } from "../src/admin-auth/admin-auth.service.js";

loadEnv({ path: resolve("../../.env.local") });

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const email = process.env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!databaseUrl || !email || !password)
    throw new Error(
      "DATABASE_URL, ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD are required.",
    );
  if (!/^[^\s@]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/.test(email))
    throw new Error("ADMIN_BOOTSTRAP_EMAIL must be a valid email address.");
  const passwordHash = await hashInitialPassword(password);
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const inserted = await client.query(
        "insert into admin_users (id,email,password_hash) values (1,$1,$2) on conflict (id) do nothing returning id",
        [email, passwordHash],
      );
      if (inserted.rowCount !== 1)
        throw new Error("The single-owner admin is already initialized.");
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.bootstrap_completed','admin_user','1','{}'::jsonb)",
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
  process.stdout.write(
    "Initial admin credentials stored. Complete mandatory TOTP enrollment at first login.\n",
  );
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Admin bootstrap failed."}\n`,
  );
  process.exitCode = 1;
});
