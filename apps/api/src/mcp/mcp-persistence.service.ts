import { Inject, Injectable, ServiceUnavailableException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { Pool } from "pg";
import { DATABASE_POOL } from "../database/readiness.js";
import { PostgresOidcAdapter } from "./postgres-oidc-adapter.js";

export type McpGrantAuthorization = { access_enabled: boolean; client_id: string; scopes: string[]; revoked_at: Date | null; client_revoked_at: Date | null };
export type McpClientRow = {
  id: string; client_id: string; client_name: string; application_type: "web" | "native";
  redirect_uris: string[]; created_at: Date; revoked_at: Date | null;
  grant_id: string | null; scopes: string[] | null; consented_at: Date | null; last_used_at: Date | null; grant_revoked_at: Date | null;
};
export type McpActivityRow = { action: string; outcome: string; occurred_at: Date; client_name: string | null; details: Record<string, unknown> };

/** Persistence boundary for OAuth records and the small MCP authorization data model. */
@Injectable()
export class McpPersistenceService implements OnModuleInit, OnModuleDestroy {
  private cleanupTimer?: NodeJS.Timeout;

  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool | undefined) {}

  onModuleInit(): void {
    if (!this.pool) return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredOauthRecords().catch(() => process.stderr.write(`${JSON.stringify({ event: "mcp_oauth_cleanup_failed" })}\n`));
    }, 60 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  private db(): Pool {
    if (!this.pool) throw new ServiceUnavailableException();
    return this.pool;
  }

  hasDatabase(): boolean { return Boolean(this.pool); }
  oidcAdapter(model: string): PostgresOidcAdapter { return new PostgresOidcAdapter(model, this.db()); }

  async ownerAccessEnabled(): Promise<boolean> {
    const result = await this.db().query<{ access_enabled: boolean }>("select access_enabled from mcp_owner_settings where id=1");
    return result.rows[0]?.access_enabled === true;
  }

  private async cleanupExpiredOauthRecords(): Promise<void> {
    await this.db().query("delete from mcp_oauth_records where expires_at is not null and expires_at<=clock_timestamp()");
  }

  async authorizeGrant(grantId: string, clientId: string): Promise<McpGrantAuthorization | undefined> {
    const result = await this.db().query<McpGrantAuthorization>(
      `select s.access_enabled,c.client_id,g.scopes,g.revoked_at,c.revoked_at as client_revoked_at
       from mcp_owner_settings s join mcp_grants g on g.provider_grant_id=$1
       join mcp_clients c on c.id=g.client_id
       where s.id=1 and g.revoked_at is null and c.client_id=$2 and c.revoked_at is null`, [grantId, clientId],
    );
    return result.rows[0];
  }

  async markGrantUsed(grantId: string): Promise<void> {
    await this.db().query("update mcp_grants set last_used_at=clock_timestamp() where provider_grant_id=$1 and revoked_at is null", [grantId]);
  }

  async listClients(): Promise<McpClientRow[]> {
    const result = await this.db().query<McpClientRow>(
      `select c.id,c.client_id,c.client_name,c.application_type,c.redirect_uris,c.created_at,c.revoked_at,
       g.provider_grant_id as grant_id,g.scopes,g.consented_at,g.last_used_at,g.revoked_at as grant_revoked_at
       from mcp_clients c left join mcp_grants g on g.client_id=c.id order by c.created_at desc limit 100`,
    );
    return result.rows;
  }

  async insertClient(clientId: string, name: string, applicationType: "web" | "native", redirects: string[]): Promise<string> {
    const result = await this.db().query<{ id: string }>(
      "insert into mcp_clients(client_id,client_name,application_type,redirect_uris) values($1,$2,$3,$4::jsonb) returning id",
      [clientId, name, applicationType, JSON.stringify(redirects)],
    );
    if (!result.rows[0]) throw new ServiceUnavailableException();
    return result.rows[0].id;
  }

  async setOwnerAccess(enabled: boolean, adminId: number): Promise<void> {
    const result = await this.db().query("update mcp_owner_settings set access_enabled=$1,updated_at=clock_timestamp(),updated_by=$2 where id=1", [enabled, adminId]);
    if (result.rowCount !== 1) throw new ServiceUnavailableException();
  }

  async clientForConsent(clientId: string): Promise<{ id: string; client_name: string; revoked_at: Date | null } | undefined> {
    const result = await this.db().query<{ id: string; client_name: string; revoked_at: Date | null }>("select id,client_name,revoked_at from mcp_clients where client_id=$1", [clientId]);
    return result.rows[0];
  }

  async activeClientRecord(clientId: string): Promise<string | undefined> {
    const result = await this.db().query<{ id: string }>("select id from mcp_clients where client_id=$1 and revoked_at is null", [clientId]);
    return result.rows[0]?.id;
  }

  async saveGrant(clientRecordId: string, grantId: string, scopes: string[]): Promise<void> {
    await this.db().query(
      `insert into mcp_grants(client_id,provider_grant_id,scopes,consented_at)
       values($1,$2,$3,clock_timestamp())
       on conflict (client_id) where revoked_at is null do update set provider_grant_id=excluded.provider_grant_id,scopes=excluded.scopes,version=mcp_grants.version+1,consented_at=excluded.consented_at,last_used_at=null,revoked_at=null`,
      [clientRecordId, grantId, scopes],
    );
  }

  async revokeClient(clientRecordId: string): Promise<string | undefined> {
    const client = await this.db().query<{ client_id: string }>("update mcp_clients set revoked_at=coalesce(revoked_at,clock_timestamp()) where id=$1 returning client_id", [clientRecordId]);
    if (!client.rows[0]) return undefined;
    await this.db().query("update mcp_grants set revoked_at=coalesce(revoked_at,clock_timestamp()),version=version+1 where client_id=$1 and revoked_at is null", [clientRecordId]);
    await this.db().query("delete from mcp_oauth_records where payload->>'clientId'=$1", [client.rows[0].client_id]);
    return client.rows[0].client_id;
  }

  async grantScopes(clientRecordId: string): Promise<{ provider_grant_id: string; scopes: string[] } | undefined> {
    const result = await this.db().query<{ provider_grant_id: string; scopes: string[] }>(
      `select g.provider_grant_id,g.scopes from mcp_grants g join mcp_clients c on c.id=g.client_id
       where c.id=$1 and c.revoked_at is null and g.revoked_at is null`, [clientRecordId],
    );
    return result.rows[0];
  }

  async reduceGrantScopes(clientRecordId: string, scopes: string[]): Promise<string[] | undefined> {
    const result = await this.db().query<{ scopes: string[] }>(
      `update mcp_grants g set scopes=$2,version=version+1
       from mcp_clients c where c.id=g.client_id and c.id=$1 and c.revoked_at is null and g.revoked_at is null
         and $2::text[] <@ g.scopes returning g.scopes`, [clientRecordId, scopes],
    );
    return result.rows[0]?.scopes;
  }

  async recentActivity(): Promise<McpActivityRow[]> {
    const result = await this.db().query<McpActivityRow>(
      "select e.action,e.outcome,e.created_at as occurred_at,c.client_name,e.details from mcp_audit_events e left join mcp_clients c on c.id=e.client_record_id order by e.created_at desc limit 50",
    );
    return result.rows;
  }

  async registeredRedirects(clientId: string): Promise<{ redirect_uris: string[]; revoked_at: Date | null } | undefined> {
    const result = await this.db().query<{ redirect_uris: string[]; revoked_at: Date | null }>("select redirect_uris,revoked_at from mcp_clients where client_id=$1", [clientId]);
    return result.rows[0];
  }

  async audit(clientRecordId: string | null, action: string, outcome: "succeeded" | "denied" | "failed", details: Record<string, unknown>): Promise<void> {
    await this.db().query("insert into mcp_audit_events(client_record_id,action,outcome,details) values($1,$2,$3,$4::jsonb)", [clientRecordId, action, outcome, JSON.stringify(details)]);
  }
}
