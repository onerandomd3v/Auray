import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

test("customer order access migrations are repeatable and preserve restrictive audited grant constraints", async (context) => {
  const connectionString = process.env.AURAY_TEST_DATABASE_URL;
  assert.ok(connectionString, "AURAY_TEST_DATABASE_URL is required for PostgreSQL integration tests");
  const target = new URL(connectionString);
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.hostname), "integration database must be local");
  assert.equal(target.pathname, "/auray_test", "integration tests may only use auray_test");

  const pool = new Pool({ connectionString, application_name: "auray-customer-order-access-migration-test", max: 2, statement_timeout: 10_000 });
  context.after(async () => pool.end());
  const db = drizzle(pool);
  const migrationsFolder = fileURLToPath(new URL("../../drizzle/", import.meta.url));
  await migrate(db, { migrationsFolder });
  await migrate(db, { migrationsFolder });

  const result = await pool.query<{
    sourceCheck: string | null;
    provenanceForeignKey: string | null;
    foreignKeyCount: number;
    restrictiveForeignKeyCount: number;
    activeIndexPredicate: string | null;
    identityIndex: boolean;
    timestampDefault: string | null;
    lifecycleTrigger: boolean;
    lifecycleFunction: boolean;
    claimScope: string | null;
  }>(`select
      (select pg_get_constraintdef(oid) from pg_constraint where conrelid='customer_order_access'::regclass and conname='customer_order_access_source_provenance_check') as "sourceCheck",
      (select pg_get_constraintdef(oid) from pg_constraint where conrelid='customer_order_access'::regclass and conname='customer_order_access_source_guest_token_order_fk') as "provenanceForeignKey",
      (select count(*)::int from pg_constraint where conrelid='customer_order_access'::regclass and contype='f') as "foreignKeyCount",
      (select count(*)::int from pg_constraint where conrelid='customer_order_access'::regclass and contype='f' and confdeltype='r') as "restrictiveForeignKeyCount",
      (select indexdef from pg_indexes where tablename='customer_order_access' and indexname='customer_order_access_active_order_uq') as "activeIndexPredicate",
      exists(select 1 from pg_indexes where tablename='customer_order_access' and indexname='customer_order_access_identity_active_idx') as "identityIndex",
      (select column_default from information_schema.columns where table_name='customer_order_access' and column_name='granted_at') as "timestampDefault",
      exists(select 1 from pg_trigger where tgrelid='customer_order_access'::regclass and tgname='customer_order_access_lifecycle' and not tgisinternal) as "lifecycleTrigger",
      exists(select 1 from pg_proc where proname='auray_customer_order_access_lifecycle') as "lifecycleFunction",
      (select pg_get_constraintdef(oid) from pg_constraint where conrelid='customer_auth_rate_limits'::regclass and conname='customer_auth_rate_limits_scope_check') as "claimScope"`);
  const row = result.rows[0]!;
  assert.match(row.sourceCheck ?? "", /verified_checkout/);
  assert.match(row.sourceCheck ?? "", /guest_claim/);
  assert.match(row.provenanceForeignKey ?? "", /FOREIGN KEY \(source_guest_token_id, order_id\) REFERENCES guest_order_tokens\(id, order_id\)/i);
  assert.equal(row.foreignKeyCount, 3);
  assert.equal(row.restrictiveForeignKeyCount, 3);
  assert.match(row.activeIndexPredicate ?? "", /revoked_at IS NULL/i);
  assert.equal(row.identityIndex, true);
  assert.match(row.timestampDefault ?? "", /clock_timestamp\(\)/i);
  assert.equal(row.lifecycleTrigger, true);
  assert.equal(row.lifecycleFunction, true);
  assert.match(row.claimScope ?? "", /claim_ip_15m/);
});
