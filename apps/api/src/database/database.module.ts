import { Module, OnModuleDestroy } from "@nestjs/common";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.js";
import { attachDatabasePoolErrorHandler, DATABASE_POOL, DatabaseReadinessService } from "./readiness.js";

export const DATABASE = Symbol("DATABASE");
export const DATABASE_POOL_CONNECTION_TIMEOUT_MS = 20_000;
export type Database = ReturnType<typeof drizzle<typeof schema.schema>>;

export function createApplicationPool(): Pool | undefined {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return undefined;
  const pool = new Pool({ connectionString, connectionTimeoutMillis: DATABASE_POOL_CONNECTION_TIMEOUT_MS, max: 10 });
  attachDatabasePoolErrorHandler(pool);
  return pool;
}

export class DatabasePoolOwner implements OnModuleDestroy {
  constructor(private readonly pool: Pool | undefined) {}
  async onModuleDestroy(): Promise<void> { await this.pool?.end(); }
}

@Module({
  providers: [
    { provide: DATABASE_POOL, useFactory: createApplicationPool },
    { provide: DATABASE, inject: [DATABASE_POOL], useFactory: (pool: Pool | undefined) => pool ? drizzle(pool, { schema }) : undefined },
    { provide: DatabasePoolOwner, inject: [DATABASE_POOL], useFactory: (pool: Pool | undefined) => new DatabasePoolOwner(pool) },
    DatabaseReadinessService,
  ],
  exports: [DATABASE_POOL, DATABASE, DatabaseReadinessService],
})
export class DatabaseModule {}
