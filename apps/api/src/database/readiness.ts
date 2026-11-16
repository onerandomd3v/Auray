import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";

export const DATABASE_POOL = Symbol("DATABASE_POOL");
export const READINESS_TIMEOUT_MS = 1_000;

export function createReadinessPool(): Pool | undefined {
  const connectionString = process.env.DATABASE_URL;
  return connectionString
    ? new Pool({ connectionString, connectionTimeoutMillis: 1_000, query_timeout: 1_000 })
    : undefined;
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
