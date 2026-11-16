import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";

export const DATABASE_POOL = Symbol("DATABASE_POOL");
export const READINESS_TIMEOUT_MS = 1_000;

export type DatabasePoolErrorClass = "connection" | "database" | "unknown";

export function classifyDatabasePoolError(error: unknown): DatabasePoolErrorClass {
  if (typeof error !== "object" || error === null || !("code" in error) || typeof error.code !== "string") return "unknown";
  if (/^(?:ECONN|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH)/.test(error.code)) return "connection";
  if (/^[0-9A-Z]{5}$/.test(error.code)) return "database";
  return "unknown";
}

export function attachDatabasePoolErrorHandler(
  pool: Pick<Pool, "on">,
  report: (errorClass: DatabasePoolErrorClass) => void = (errorClass) => {
    process.stderr.write(`${JSON.stringify({ event: "database_pool_error", errorClass })}\n`);
  },
): void {
  pool.on("error", (error) => {
    report(classifyDatabasePoolError(error));
  });
}

export function createReadinessPool(): Pool | undefined {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return undefined;
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 1_000, query_timeout: 1_000 });
  attachDatabasePoolErrorHandler(pool);
  return pool;
}

export async function runReadinessQuery(query: () => Promise<unknown>, timeoutMs = READINESS_TIMEOUT_MS): Promise<boolean> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      query(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Readiness check timed out.")), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

@Injectable()
export class DatabaseReadinessService implements OnModuleDestroy {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  async isReady(): Promise<boolean> {
    if (!this.pool) return false;
    return runReadinessQuery(() => this.pool!.query("select 1"));
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}
