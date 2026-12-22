import assert from "node:assert/strict";
import test from "node:test";
import { databaseMigrationUrl } from "../../src/config/database-migration-url.js";

test("migration connections prefer the dedicated URL and fall back to the runtime URL", () => {
  assert.equal(databaseMigrationUrl({ DATABASE_URL: "postgres://runtime/db" }), "postgres://runtime/db");
  assert.equal(databaseMigrationUrl({ DATABASE_URL: "postgres://runtime/db", DATABASE_MIGRATION_URL: "postgres://direct/db" }), "postgres://direct/db");
  assert.equal(databaseMigrationUrl({ DATABASE_URL: "postgres://runtime/db", DATABASE_MIGRATION_URL: "  " }), "postgres://runtime/db");
  assert.equal(databaseMigrationUrl({}), undefined);
});
