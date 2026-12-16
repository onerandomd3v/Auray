import { Inject, Injectable, ServiceUnavailableException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { Pool } from "pg";
import { DATABASE_POOL } from "../database/readiness.js";
import { PostgresOidcAdapter } from "./postgres-oidc-adapter.js";

const MCP_CLIENT_LOCK_NAMESPACE = 5_065_552;

export type McpGrantAuthorization = { access_enabled: boolean; client_id: string; client_record_id: string; scopes: string[]; revoked_at: Date | null; client_revoked_at: Date | null };
export type McpClientRow = {
  id: string; client_id: string; client_name: string; application_type: "web" | "native";
  redirect_uris: string[]; created_at: Date; revoked_at: Date | null;
  grant_id: string | null; scopes: string[] | null; consented_at: Date | null; last_used_at: Date | null; grant_revoked_at: Date | null;
};
export type McpActivityRow = { action: string; outcome: string; occurred_at: Date; client_name: string | null; details: Record<string, unknown> };
type AuditEvent = { action: string; outcome: "succeeded" | "denied" | "failed"; details: Record<string, unknown> };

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

  /** Serializes provider and Auray mutations for one client across database connections. */
  async withClientMutationLock<T>(clientRecordId: string, operation: () => Promise<T>): Promise<T> {
    const connection = await this.db().connect();
    let locked = false;
    let discardConnection = false;
    try {
      await connection.query("select pg_advisory_lock($1,hashtext($2))", [MCP_CLIENT_LOCK_NAMESPACE, clientRecordId]);
      locked = true;
      return await operation();
    } finally {
      if (locked) {
        try { await connection.query("select pg_advisory_unlock($1,hashtext($2))", [MCP_CLIENT_LOCK_NAMESPACE, clientRecordId]); }
        catch { discardConnection = true; }
      }
      connection.release(discardConnection);
    }
  }

  async ownerAccessEnabled(): Promise<boolean> {
    const result = await this.db().query<{ access_enabled: boolean }>("select access_enabled from mcp_owner_settings where id=1");
    return result.rows[0]?.access_enabled === true;
  }

  private async cleanupExpiredOauthRecords(): Promise<void> {
    await this.db().query("delete from mcp_oauth_records where expires_at is not null and expires_at<=clock_timestamp()");
  }

  async authorizeGrant(grantId: string, clientId: string): Promise<McpGrantAuthorization | undefined> {
    const result = await this.db().query<McpGrantAuthorization>(
      `select s.access_enabled,c.client_id,c.id as client_record_id,g.scopes,g.revoked_at,c.revoked_at as client_revoked_at
       from mcp_owner_settings s join mcp_grants g on g.provider_grant_id=$1
       join mcp_clients c on c.id=g.client_id
       where s.id=1 and g.revoked_at is null and c.client_id=$2 and c.revoked_at is null`, [grantId, clientId],
    );
    return result.rows[0];
  }

  async markGrantUsed(grantId: string, clientId: string, expectedScopes: string[]): Promise<boolean> {
    const result = await this.db().query(
      `update mcp_grants g set last_used_at=clock_timestamp()
       from mcp_owner_settings s,mcp_clients c
       where g.provider_grant_id=$1 and g.client_id=c.id and c.client_id=$2
         and c.revoked_at is null and g.revoked_at is null and s.id=1 and s.access_enabled=true
         and g.scopes=$3::text[]
       returning g.provider_grant_id`,
      [grantId, clientId, expectedScopes],
    );
    return result.rowCount === 1;
  }

  async listClients(): Promise<McpClientRow[]> {
    const result = await this.db().query<McpClientRow>(
      `select c.id,c.client_id,c.client_name,c.application_type,c.redirect_uris,c.created_at,c.revoked_at,
       g.provider_grant_id as grant_id,g.scopes,g.consented_at,g.last_used_at,g.revoked_at as grant_revoked_at
       from mcp_clients c left join mcp_grants g on g.client_id=c.id order by c.created_at desc limit 100`,
    );
    return result.rows;
  }

  async registerClient(clientId: string, name: string, applicationType: "web" | "native", redirects: string[], providerMetadata: Record<string, unknown>): Promise<string> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const result = await connection.query<{ id: string }>(
        "insert into mcp_clients(client_id,client_name,application_type,redirect_uris) values($1,$2,$3,$4::jsonb) returning id",
        [clientId, name, applicationType, JSON.stringify(redirects)],
      );
      const id = result.rows[0]?.id;
      if (!id) throw new ServiceUnavailableException();
      await this.oidcAdapter("Client").insertClientUsing(connection, clientId, providerMetadata as never);
      await connection.query(
        "insert into mcp_audit_events(client_record_id,action,outcome,details) values($1,'client.registered','succeeded',$2::jsonb)",
        [id, JSON.stringify({ applicationType, redirectCount: redirects.length })],
      );
      await connection.query("commit");
      return id;
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  }

  async setOwnerAccess(enabled: boolean, adminId: number): Promise<void> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const result = await connection.query("update mcp_owner_settings set access_enabled=$1,updated_at=clock_timestamp(),updated_by=$2 where id=1", [enabled, adminId]);
      if (result.rowCount !== 1) throw new ServiceUnavailableException();
      await connection.query("insert into mcp_audit_events(client_record_id,action,outcome,details) values(null,$1,'succeeded',$2::jsonb)", [enabled ? "access.enabled" : "access.disabled", JSON.stringify({ ownerId: adminId })]);
      await connection.query("commit");
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    } finally { connection.release(); }
  }

  async saveDeniedInteraction(uid: string, payload: Record<string, unknown>, ttl: number): Promise<void> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      await this.oidcAdapter("Interaction").upsertUsing(connection, uid, payload as never, ttl);
      await connection.query("insert into mcp_audit_events(client_record_id,action,outcome,details) values(null,'authorization.denied','denied',$1::jsonb)", [JSON.stringify({ scopeCount: 0 })]);
      await connection.query("commit");
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    } finally { connection.release(); }
  }

  async clientForConsent(clientId: string): Promise<{ id: string; client_name: string; revoked_at: Date | null } | undefined> {
    const result = await this.db().query<{ id: string; client_name: string; revoked_at: Date | null }>("select id,client_name,revoked_at from mcp_clients where client_id=$1", [clientId]);
    return result.rows[0];
  }

  async activeClientRecord(clientId: string): Promise<string | undefined> {
    const result = await this.db().query<{ id: string }>("select id from mcp_clients where client_id=$1 and revoked_at is null", [clientId]);
    return result.rows[0]?.id;
  }

  async saveGrantLocked(clientRecordId: string, grantId: string, scopes: string[], audit?: AuditEvent): Promise<void> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const client = await connection.query<{ id: string }>("select id from mcp_clients where id=$1 and revoked_at is null for update", [clientRecordId]);
      if (!client.rows[0]) throw new Error("MCP client is revoked or unavailable.");
      const grants = await connection.query<{ id: string; revoked_at: Date | null }>("select id,revoked_at from mcp_grants where client_id=$1 for update", [clientRecordId]);
      const active = grants.rows.find((grant) => grant.revoked_at === null);
      if (active) {
        await connection.query(
          "update mcp_grants set provider_grant_id=$2,scopes=$3,version=version+1,consented_at=clock_timestamp(),last_used_at=null where id=$1 and revoked_at is null",
          [active.id, grantId, scopes],
        );
      } else {
        await connection.query(
          "insert into mcp_grants(client_id,provider_grant_id,scopes,consented_at) values($1,$2,$3,clock_timestamp())",
          [clientRecordId, grantId, scopes],
        );
      }
      if (audit) await connection.query("insert into mcp_audit_events(client_record_id,action,outcome,details) values($1,$2,$3,$4::jsonb)", [clientRecordId, audit.action, audit.outcome, JSON.stringify(audit.details)]);
      await connection.query("commit");
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  }

  async revokeClient(clientRecordId: string, audit?: AuditEvent): Promise<string | undefined> {
    return this.withClientMutationLock(clientRecordId, () => this.revokeClientLocked(clientRecordId, audit));
  }

  async revokeClientLocked(clientRecordId: string, audit?: AuditEvent): Promise<string | undefined> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const client = await connection.query<{ client_id: string }>("select client_id from mcp_clients where id=$1 for update", [clientRecordId]);
      if (!client.rows[0]) { await connection.query("commit"); return undefined; }
      await connection.query("update mcp_clients set revoked_at=coalesce(revoked_at,clock_timestamp()) where id=$1", [clientRecordId]);
      await connection.query("update mcp_grants set revoked_at=coalesce(revoked_at,clock_timestamp()),version=version+1 where client_id=$1 and revoked_at is null", [clientRecordId]);
      await connection.query("delete from mcp_oauth_records where model<>'Client' and payload->>'clientId'=$1", [client.rows[0].client_id]);
      if (audit) await connection.query("insert into mcp_audit_events(client_record_id,action,outcome,details) values($1,$2,$3,$4::jsonb)", [clientRecordId, audit.action, audit.outcome, JSON.stringify(audit.details)]);
      await connection.query("commit");
      return client.rows[0].client_id;
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  }

  /** Mirrors provider-side refresh-token reuse revocation into Auray's authorization gate. */
  async revokeProviderGrant(providerGrantId: string): Promise<void> {
    const existing = await this.db().query<{ client_id: string }>(
      "select client_id from mcp_grants where provider_grant_id=$1 and revoked_at is null",
      [providerGrantId],
    );
    const clientRecordId = existing.rows[0]?.client_id;
    if (!clientRecordId) return;
    await this.withClientMutationLock(clientRecordId, async () => {
      const connection = await this.db().connect();
      try {
        await connection.query("begin");
        await connection.query(
          "update mcp_grants set revoked_at=clock_timestamp(),version=version+1 where client_id=$1 and provider_grant_id=$2 and revoked_at is null",
          [clientRecordId, providerGrantId],
        );
        await connection.query("delete from mcp_oauth_records where grant_id=$1", [providerGrantId]);
        await connection.query(
          "insert into mcp_audit_events(client_record_id,action,outcome,details) values($1,'authorization.provider_grant_revoked','succeeded',$2::jsonb)",
          [clientRecordId, JSON.stringify({ reason: "provider_reuse_detection" })],
        );
        await connection.query("commit");
      } catch (error) {
        await connection.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    });
  }

  async grantScopes(clientRecordId: string): Promise<{ provider_grant_id: string; scopes: string[] } | undefined> {
    const result = await this.db().query<{ provider_grant_id: string; scopes: string[] }>(
      `select g.provider_grant_id,g.scopes from mcp_grants g join mcp_clients c on c.id=g.client_id
       where c.id=$1 and c.revoked_at is null and g.revoked_at is null`, [clientRecordId],
    );
    return result.rows[0];
  }

  async reduceGrantScopesLocked(clientRecordId: string, scopes: string[], audit?: AuditEvent): Promise<{ provider_grant_id: string; scopes: string[] } | undefined> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const client = await connection.query<{ id: string }>("select id from mcp_clients where id=$1 and revoked_at is null for update", [clientRecordId]);
      if (!client.rows[0]) { await connection.query("rollback"); return undefined; }
      const current = await connection.query<{ id: string; provider_grant_id: string; scopes: string[] }>(
        "select id,provider_grant_id,scopes from mcp_grants where client_id=$1 and revoked_at is null for update", [clientRecordId],
      );
      const grant = current.rows[0];
      if (!grant || !scopes.every((scope) => grant.scopes.includes(scope))) { await connection.query("rollback"); return undefined; }
      const updated = await connection.query<{ scopes: string[] }>(
        "update mcp_grants set scopes=$2,version=version+1 where id=$1 and revoked_at is null returning scopes",
        [grant.id, scopes],
      );
      if (audit) await connection.query("insert into mcp_audit_events(client_record_id,action,outcome,details) values($1,$2,$3,$4::jsonb)", [clientRecordId, audit.action, audit.outcome, JSON.stringify(audit.details)]);
      await connection.query("commit");
      return updated.rows[0] ? { provider_grant_id: grant.provider_grant_id, scopes: updated.rows[0].scopes } : undefined;
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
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
