import assert from "node:assert/strict";
import test from "node:test";
import { createApplicationPool, DATABASE_POOL_CONNECTION_TIMEOUT_MS } from "../../src/database/database.module.js";

test("application database pool allows twenty seconds to establish or acquire a connection", async () => {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://auray:test@127.0.0.1:1/auray";
  try {
    const pool = createApplicationPool();
    assert.ok(pool);
    assert.equal(pool.options.connectionTimeoutMillis, 20_000);
    assert.equal(DATABASE_POOL_CONNECTION_TIMEOUT_MS, 20_000);
    await pool.end();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});
