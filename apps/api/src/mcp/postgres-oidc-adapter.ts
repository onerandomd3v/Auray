import type { Adapter, AdapterPayload } from "oidc-provider";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";

type StoredRecord = AdapterPayload & { consumed?: number };

export function oidcRecordLookupKey(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Durable oidc-provider model adapter. Consume and replay detection are serialized by PostgreSQL. */
export class PostgresOidcAdapter implements Adapter {
  constructor(private readonly model: string, private readonly pool: Pool) {}

  /** Inserts a pre-registered client record without ever replacing existing provider metadata. */
  async insertClientUsing(connection: PoolClient, id: string, payload: AdapterPayload): Promise<void> {
    if (this.model !== "Client") throw new Error("Insert-only registration is only supported for OAuth clients.");
    const result = await connection.query(
      `insert into mcp_oauth_records(model,record_id,payload,grant_id,uid,user_code,expires_at,consumed_at)
       values($1,$2,$3::jsonb,$4,$5,$6,null,null) on conflict(model,record_id) do nothing returning record_id`,
      [this.model, oidcRecordLookupKey(id), JSON.stringify(payload), payload.grantId ?? null, typeof payload.uid === "string" ? oidcRecordLookupKey(payload.uid) : null, typeof payload.userCode === "string" ? oidcRecordLookupKey(payload.userCode) : null],
    );
    if (result.rowCount !== 1) throw new Error("OAuth client metadata already exists.");
  }

  async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    if (this.model === "Client") {
      const result = await this.pool.query(
        `insert into mcp_oauth_records(model,record_id,payload,grant_id,uid,user_code,expires_at,consumed_at)
         values($1,$2,$3::jsonb,$4,$5,$6,null,null) on conflict(model,record_id) do nothing returning record_id`,
        [this.model, oidcRecordLookupKey(id), JSON.stringify(payload), payload.grantId ?? null, typeof payload.uid === "string" ? oidcRecordLookupKey(payload.uid) : null, typeof payload.userCode === "string" ? oidcRecordLookupKey(payload.userCode) : null],
      );
      if (result.rowCount !== 1) throw new Error("OAuth client metadata already exists.");
      return;
    }
    const expiry = Number.isFinite(expiresIn) ? new Date(Date.now() + Math.max(0, expiresIn!) * 1000) : null;
    if (this.model === "ReplayDetection") {
      const inserted = await this.pool.query(
        `insert into mcp_oauth_records(model,record_id,payload,grant_id,uid,user_code,expires_at)
         values($1,$2,$3::jsonb,$4,$5,$6,$7)
         on conflict(model,record_id) do update set payload=excluded.payload,grant_id=excluded.grant_id,uid=excluded.uid,user_code=excluded.user_code,expires_at=excluded.expires_at,consumed_at=null
         where mcp_oauth_records.expires_at <= clock_timestamp()
         returning record_id`,
        [this.model, oidcRecordLookupKey(id), JSON.stringify(payload), payload.grantId ?? null, typeof payload.uid === "string" ? oidcRecordLookupKey(payload.uid) : null, typeof payload.userCode === "string" ? oidcRecordLookupKey(payload.userCode) : null, expiry],
      );
      if (inserted.rowCount !== 1) throw new Error("Replay record already exists.");
      return;
    }
    await this.pool.query(
      `insert into mcp_oauth_records(model,record_id,payload,grant_id,uid,user_code,expires_at,consumed_at)
       values($1,$2,$3::jsonb,$4,$5,$6,$7,$8)
       on conflict(model,record_id) do update set payload=excluded.payload,grant_id=excluded.grant_id,uid=excluded.uid,user_code=excluded.user_code,expires_at=excluded.expires_at,consumed_at=excluded.consumed_at`,
      [this.model, oidcRecordLookupKey(id), JSON.stringify(payload), payload.grantId ?? null, typeof payload.uid === "string" ? oidcRecordLookupKey(payload.uid) : null, typeof payload.userCode === "string" ? oidcRecordLookupKey(payload.userCode) : null, expiry, typeof payload.consumed === "number" ? payload.consumed : null],
    );
  }

  /** Persists a non-client OIDC record on a caller-owned transaction connection. */
  async upsertUsing(connection: PoolClient, id: string, payload: AdapterPayload, expiresIn: number): Promise<void> {
    if (this.model === "Client" || this.model === "ReplayDetection") throw new Error("This OAuth model cannot be written through a decision transaction.");
    const expiry = new Date(Date.now() + Math.max(0, expiresIn) * 1000);
    await connection.query(
      `insert into mcp_oauth_records(model,record_id,payload,grant_id,uid,user_code,expires_at,consumed_at)
       values($1,$2,$3::jsonb,$4,$5,$6,$7,$8)
       on conflict(model,record_id) do update set payload=excluded.payload,grant_id=excluded.grant_id,uid=excluded.uid,user_code=excluded.user_code,expires_at=excluded.expires_at,consumed_at=excluded.consumed_at`,
      [this.model, oidcRecordLookupKey(id), JSON.stringify(payload), payload.grantId ?? null, typeof payload.uid === "string" ? oidcRecordLookupKey(payload.uid) : null, typeof payload.userCode === "string" ? oidcRecordLookupKey(payload.userCode) : null, expiry, typeof payload.consumed === "number" ? payload.consumed : null],
    );
  }

  async find(id: string): Promise<StoredRecord | undefined> {
    const result = await this.pool.query<{ payload: StoredRecord; consumed_at: string | null }>(
      `select payload,consumed_at from mcp_oauth_records where model=$1 and record_id=$2 and (expires_at is null or expires_at>clock_timestamp())`,
      [this.model, oidcRecordLookupKey(id)],
    );
    const row = result.rows[0];
    return row ? { ...row.payload, ...(row.consumed_at ? { consumed: Number(row.consumed_at) } : {}) } : undefined;
  }

  async findByUid(uid: string): Promise<StoredRecord | undefined> {
    const result = await this.pool.query<{ record_id: string; payload: StoredRecord; consumed_at: string | null }>(
      `select record_id,payload,consumed_at from mcp_oauth_records where model=$1 and uid=$2 and (expires_at is null or expires_at>clock_timestamp()) limit 1`,
      [this.model, oidcRecordLookupKey(uid)],
    );
    const row = result.rows[0];
    return row ? { ...row.payload, ...(row.consumed_at ? { consumed: Number(row.consumed_at) } : {}) } : undefined;
  }

  async findByUserCode(userCode: string): Promise<StoredRecord | undefined> {
    const result = await this.pool.query<{ payload: StoredRecord; consumed_at: string | null }>(
      `select payload,consumed_at from mcp_oauth_records where model=$1 and user_code=$2 and (expires_at is null or expires_at>clock_timestamp()) limit 1`,
      [this.model, oidcRecordLookupKey(userCode)],
    );
    const row = result.rows[0];
    return row ? { ...row.payload, ...(row.consumed_at ? { consumed: Number(row.consumed_at) } : {}) } : undefined;
  }

  async consume(id: string): Promise<void> {
    const result = await this.pool.query(
      `update mcp_oauth_records set consumed_at=extract(epoch from clock_timestamp())::bigint,
       payload=jsonb_set(payload,'{consumed}',to_jsonb(extract(epoch from clock_timestamp())::bigint),true)
       where model=$1 and record_id=$2 and consumed_at is null and (expires_at is null or expires_at>clock_timestamp()) returning record_id`,
      [this.model, oidcRecordLookupKey(id)],
    );
    if (result.rowCount !== 1) throw new Error("OAuth record is expired or already consumed.");
  }

  async destroy(id: string): Promise<void> {
    await this.pool.query("delete from mcp_oauth_records where model=$1 and record_id=$2", [this.model, oidcRecordLookupKey(id)]);
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await this.pool.query("delete from mcp_oauth_records where grant_id=$1", [grantId]);
  }

  async cleanupExpired(): Promise<number> {
    const result = await this.pool.query("delete from mcp_oauth_records where expires_at is not null and expires_at<=clock_timestamp()");
    return result.rowCount ?? 0;
  }
}
