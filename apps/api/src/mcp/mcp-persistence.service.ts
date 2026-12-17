import { ConflictException, Inject, Injectable, ServiceUnavailableException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { sql, type SQL } from "drizzle-orm";
import { DATABASE_POOL } from "../database/readiness.js";
import { PostgresOidcAdapter } from "./postgres-oidc-adapter.js";
import { oidcRecordLookupKey } from "./postgres-oidc-adapter.js";
import { parseMcpScopeString } from "./mcp-scopes.js";
import type { McpWriteTransaction } from "./mcp-write-capabilities.js";

const MCP_CLIENT_LOCK_NAMESPACE = 5_065_552;

function parameterizedSql(query: string, values: unknown[]): SQL {
  const fragments = query.split(/(\$\d+)/g).filter(Boolean).map((part) => {
    const parameter = /^\$(\d+)$/.exec(part);
    return parameter ? sql`${values[Number(parameter[1]) - 1]}` : sql.raw(part);
  });
  return sql.join(fragments, sql.empty());
}

async function transactionQuery<T extends Record<string, unknown>>(transaction: McpWriteTransaction, query: string, values: unknown[] = []): Promise<{ rows: T[]; rowCount: number }> {
  if (transaction.kind === "postgres") {
    const result = await transaction.handle.query<T>(query, values);
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }
  const result = await transaction.handle.execute(parameterizedSql(query, values));
  const rows = result.rows as T[];
  return { rows, rowCount: result.rowCount ?? rows.length };
}

function tokenHasAudience(value: unknown, resourceAudience: string): boolean {
  return value === resourceAudience || Array.isArray(value) && value.includes(resourceAudience);
}

export type McpGrantAuthorization = { access_enabled: boolean; client_id: string; client_record_id: string; scopes: string[]; revoked_at: Date | null; client_revoked_at: Date | null };
export type McpClientRow = {
  id: string; client_id: string; client_name: string; application_type: "web" | "native";
  redirect_uris: string[]; created_at: Date; revoked_at: Date | null;
  grant_id: string | null; scopes: string[] | null; consented_at: Date | null; last_used_at: Date | null; grant_revoked_at: Date | null;
};
export type McpActivityRow = { action: string; outcome: string; occurred_at: Date; client_name: string | null; details: Record<string, unknown> };
export type McpActionState = "pending" | "approved" | "rejected" | "expired" | "executing" | "committed" | "stale" | "failed" | "uncertain" | "revoked";
export type McpActionProposal = Readonly<{
  ownerAdminId: number; integrationId: string; oauthClientId: string; capability: string; schemaVersion: number;
  normalizedArguments: Record<string, unknown>; requestDigest: string; idempotencyKey: string; operationTarget: string;
  authorizationBasis?: "integration_scope" | "integration_delegated" | "owner_verified";
  expectedState: Record<string, unknown>; requiredScopes: string[]; grantVersion: number; ownerAccessGeneration: number; writeGateGeneration: number;
  risk: "routine" | "sensitive" | "high-impact"; expiresAt: Date;
}>;
export type McpActionRow = {
  id: string; owner_admin_id: number; integration_id: string; oauth_client_id: string; capability: string;
  schema_version: number; normalized_arguments: Record<string, unknown> | null; request_digest: string;
  idempotency_key: string; operation_target: string; expected_state: Record<string, unknown>; required_scopes: string[];
  grant_version: number; risk: string; status: McpActionState; authorization_basis: "integration_scope" | "integration_delegated" | "owner_verified"; approval_owner_admin_id: number | null; approved_at: Date | null;
  owner_access_generation: number;
  write_gate_generation: number;
  verification_evidence: Record<string, unknown> | null;
  expires_at: Date; execution_started_at: Date | null; execution_finished_at: Date | null; outcome: string | null;
  safe_result: Record<string, unknown> | null; safe_failure_code: string | null; provider_intent_reference: string | null;
  audit_correlation_id: string; created_at: Date; updated_at: Date; client_name?: string;
};
export type McpActionAuthorizationSnapshot = Readonly<{ ownerAdminId: number; grantVersion: number; ownerAccessGeneration: number; writeGateGeneration: number }>;
export type McpExecutionTokenBinding = Readonly<{ accessTokenRecordId: string; providerGrantId: string; providerGrantRecordId: string; resourceAudience: string }>;
type McpActionTokenIdentity = { integrationId: string; oauthClientId: string; scopes: readonly string[] } & McpExecutionTokenBinding;
type LiveActionAuthorization = {
  access_enabled: boolean; authorization_generation: number; writes_enabled: boolean; write_generation: number;
  client_id: string; client_revoked_at: Date | null; grant_version: number; grant_scopes: string[];
  grant_revoked_at: Date | null; provider_grant_id: string; owner_admin_id: number | null;
};
export type McpOwnerActionEvent = Readonly<{ action: string; outcome: string; occurred_at: Date; client_name: string; details: Record<string, unknown> }>;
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
      void this.cleanupExpiredActions().catch(() => process.stderr.write(`${JSON.stringify({ event: "mcp_action_cleanup_failed" })}\n`));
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
    } catch (error) {
      if (!locked) discardConnection = true;
      throw error;
    } finally {
      if (locked) {
        try {
          const unlocked = await connection.query<{ pg_advisory_unlock: boolean }>("select pg_advisory_unlock($1,hashtext($2))", [MCP_CLIENT_LOCK_NAMESPACE, clientRecordId]);
          if (unlocked.rows[0]?.pg_advisory_unlock !== true) discardConnection = true;
        } catch { discardConnection = true; }
      }
      connection.release(discardConnection);
    }
  }

  async ownerAccessEnabled(): Promise<boolean> {
    const result = await this.db().query<{ access_enabled: boolean }>("select access_enabled from mcp_owner_settings where id=1");
    return result.rows[0]?.access_enabled === true;
  }

  async writeGateState(): Promise<{ enabled: boolean; generation: number }> {
    const result = await this.db().query<{ writes_enabled: boolean; write_generation: number }>("select writes_enabled,write_generation from mcp_owner_settings where id=1");
    return { enabled: result.rows[0]?.writes_enabled === true, generation: result.rows[0]?.write_generation ?? 1 };
  }

  async setOwnerWriteGate(enabled: boolean, adminId: number): Promise<void> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const updated = await connection.query<{ write_generation: number }>(
        `update mcp_owner_settings set writes_enabled=$1,write_generation=write_generation+case when writes_enabled is distinct from $1 then 1 else 0 end,updated_at=clock_timestamp(),updated_by=$2 where id=1 returning write_generation`,
        [enabled, adminId],
      );
      if (!updated.rows[0]) throw new ServiceUnavailableException();
      if (!enabled) await this.invalidateUnexecutedActions(connection, "owner_write_gate_disabled", undefined, adminId);
      await connection.query("insert into mcp_audit_events(client_record_id,action,outcome,details) values(null,$1,'succeeded',$2::jsonb)", [enabled ? "writes.enabled" : "writes.disabled", JSON.stringify({ ownerId: adminId, writeGeneration: updated.rows[0].write_generation })]);
      await connection.query("commit");
    } catch (error) { await connection.query("rollback").catch(() => undefined); throw error; }
    finally { connection.release(); }
  }

  /** Reserve an action identity and its immutable proposal in one transaction. */
  async createActionProposal(proposal: McpActionProposal): Promise<{ action: McpActionRow; replayed: boolean }> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      await connection.query("select pg_advisory_xact_lock($1,hashtext($2))", [MCP_CLIENT_LOCK_NAMESPACE, proposal.integrationId]);
      const authorization = await connection.query<{ access_enabled: boolean; authorization_generation: number; writes_enabled: boolean; write_generation: number; client_id: string; client_revoked_at: Date | null; grant_version: number; grant_scopes: string[]; grant_revoked_at: Date | null }>(
        `select s.access_enabled,s.authorization_generation,s.writes_enabled,s.write_generation,c.client_id,c.revoked_at as client_revoked_at,g.version as grant_version,g.scopes as grant_scopes,g.revoked_at as grant_revoked_at
         from mcp_owner_settings s join mcp_clients c on c.id=$1 join mcp_grants g on g.client_id=c.id and g.provider_grant_id is not null and g.revoked_at is null
         where s.id=1 order by g.consented_at desc limit 1 for update of s,c,g`, [proposal.integrationId],
      );
      const live = authorization.rows[0];
      if (!live || !live.access_enabled || !live.writes_enabled || live.client_revoked_at || live.grant_revoked_at || live.client_id !== proposal.oauthClientId ||
        live.grant_version !== proposal.grantVersion || live.authorization_generation !== proposal.ownerAccessGeneration ||
        live.write_generation !== proposal.writeGateGeneration ||
        proposal.requiredScopes.some((scope) => !live.grant_scopes.includes(scope))) {
        throw new ConflictException({ code: "MCP_ACTION_AUTHORIZATION_CHANGED" });
      }
      const inserted = await connection.query<McpActionRow>(
        `insert into mcp_actions(owner_admin_id,integration_id,oauth_client_id,capability,schema_version,normalized_arguments,request_digest,idempotency_key,operation_target,expected_state,required_scopes,grant_version,owner_access_generation,write_gate_generation,risk,status,authorization_basis,expires_at)
         values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,'pending',$16,$17)
         on conflict(owner_admin_id,integration_id,capability,idempotency_key) do nothing returning *`,
        [proposal.ownerAdminId, proposal.integrationId, proposal.oauthClientId, proposal.capability, proposal.schemaVersion,
          JSON.stringify(proposal.normalizedArguments), proposal.requestDigest, proposal.idempotencyKey, proposal.operationTarget,
          JSON.stringify(proposal.expectedState), proposal.requiredScopes, proposal.grantVersion, proposal.ownerAccessGeneration, proposal.writeGateGeneration, proposal.risk, proposal.authorizationBasis ?? (proposal.risk === "routine" ? "integration_scope" : "owner_verified"), proposal.expiresAt],
      );
      const created = inserted.rows[0];
      if (created) {
        await connection.query(
          `insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
           values($1,'integration',$2,$3,$4,'proposed','succeeded',$5::jsonb,clock_timestamp())`,
          [created.id, proposal.integrationId, proposal.oauthClientId, proposal.capability, JSON.stringify({ risk: proposal.risk, target: proposal.operationTarget, authorizationBasis: created.authorization_basis })],
        );
        await connection.query("commit");
        return { action: created, replayed: false };
      }
      const existing = await connection.query<McpActionRow>(
        `select * from mcp_actions where owner_admin_id=$1 and integration_id=$2 and capability=$3 and idempotency_key=$4 for update`,
        [proposal.ownerAdminId, proposal.integrationId, proposal.capability, proposal.idempotencyKey],
      );
      const action = existing.rows[0];
      if (!action || action.oauth_client_id !== proposal.oauthClientId || action.request_digest !== proposal.requestDigest ||
        action.grant_version !== proposal.grantVersion || action.owner_access_generation !== proposal.ownerAccessGeneration ||
        action.write_gate_generation !== proposal.writeGateGeneration) {
        throw new ConflictException({ code: "MCP_ACTION_IDEMPOTENCY_CONFLICT" });
      }
      await connection.query("commit");
      return { action, replayed: true };
    } catch (error) {
      await connection.query("rollback").catch(() => undefined);
      throw error;
    } finally { connection.release(); }
  }

  async actionAuthorizationSnapshot(integrationId: string, oauthClientId: string, requiredScopes: readonly string[]): Promise<McpActionAuthorizationSnapshot | undefined> {
    const result = await this.db().query<{ owner_admin_id: number; grant_version: number; owner_access_generation: number; write_generation: number }>(
      `select u.id as owner_admin_id,g.version as grant_version,s.authorization_generation as owner_access_generation,s.write_generation
       from mcp_owner_settings s join mcp_clients c on c.id=$1 and c.revoked_at is null and c.client_id=$2
       join mcp_grants g on g.client_id=c.id and g.revoked_at is null and g.provider_grant_id is not null
       join admin_users u on u.id=1 and u.disabled_at is null
       where s.id=1 and s.access_enabled=true and s.writes_enabled=true and $3::text[] <@ g.scopes order by g.consented_at desc limit 1`,
      [integrationId, oauthClientId, [...requiredScopes]],
    );
    const row = result.rows[0];
    return row ? { ownerAdminId: row.owner_admin_id, grantVersion: row.grant_version, ownerAccessGeneration: row.owner_access_generation, writeGateGeneration: row.write_generation } : undefined;
  }

  async actionForExecution(actionId: string, integrationId: string, oauthClientId: string): Promise<McpActionRow | undefined> {
    const result = await this.db().query<McpActionRow>(
      `select * from mcp_actions where id=$1 and integration_id=$2 and oauth_client_id=$3`, [actionId, integrationId, oauthClientId],
    );
    return result.rows[0];
  }

  private async assertExactActionTokenBinding(transaction: McpWriteTransaction, identity: McpActionTokenIdentity, currentProviderGrantId: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(identity.accessTokenRecordId) || !/^[a-f0-9]{64}$/.test(identity.providerGrantRecordId) ||
      identity.providerGrantRecordId !== oidcRecordLookupKey(identity.providerGrantId) || identity.providerGrantId !== currentProviderGrantId || !identity.resourceAudience) {
      throw new ConflictException({ code: "MCP_ACTION_TOKEN_BINDING_INVALID" });
    }
    const providerGrant = await transactionQuery<{ payload: Record<string, unknown>; valid: boolean }>(transaction,
      `select payload,(expires_at is null or expires_at>clock_timestamp()) as valid from mcp_oauth_records where model='Grant' and record_id=$1 for update`, [identity.providerGrantRecordId],
    );
    const grantPayload = providerGrant.rows[0]?.payload;
    const resourceGrants = grantPayload?.resources;
    const resourceScopes = resourceGrants && typeof resourceGrants === "object" && !Array.isArray(resourceGrants)
      ? parseMcpScopeString((resourceGrants as Record<string, unknown>)[identity.resourceAudience]) : null;
    if (!grantPayload || providerGrant.rows[0]?.valid !== true || grantPayload.clientId !== identity.oauthClientId || !resourceScopes ||
      identity.scopes.some((scope) => !resourceScopes.includes(scope as never))) {
      throw new ConflictException({ code: "MCP_ACTION_PROVIDER_GRANT_REVOKED" });
    }
    const currentToken = await transactionQuery<{ payload: Record<string, unknown>; valid: boolean }>(transaction,
      `select payload,(expires_at is not null and expires_at>clock_timestamp()) as valid from mcp_oauth_records where model='AccessToken' and record_id=$1 and grant_id=$2 for update`,
      [identity.accessTokenRecordId, identity.providerGrantId],
    );
    const tokenPayload = currentToken.rows[0]?.payload;
    const tokenScopes = parseMcpScopeString(tokenPayload?.scope);
    if (!tokenPayload || currentToken.rows[0]?.valid !== true || tokenPayload.clientId !== identity.oauthClientId ||
      tokenPayload.grantId !== identity.providerGrantId || !tokenHasAudience(tokenPayload.aud, identity.resourceAudience) ||
      !tokenScopes || tokenScopes.length !== identity.scopes.length || identity.scopes.some((scope) => !tokenScopes.includes(scope as never))) {
      throw new ConflictException({ code: "MCP_ACTION_ACCESS_TOKEN_INVALID" });
    }
  }

  private async lockCurrentActionAuthorization(transaction: McpWriteTransaction, identity: McpActionTokenIdentity): Promise<LiveActionAuthorization | undefined> {
    const authorization = await transactionQuery<LiveActionAuthorization>(transaction,
      `select s.access_enabled,s.authorization_generation,s.writes_enabled,s.write_generation,c.client_id,c.revoked_at as client_revoked_at,
        g.version as grant_version,g.scopes as grant_scopes,g.revoked_at as grant_revoked_at,g.provider_grant_id,u.id as owner_admin_id
       from mcp_owner_settings s join mcp_clients c on c.id=$1
       join mcp_grants g on g.client_id=c.id and g.provider_grant_id is not null and g.revoked_at is null
       join admin_users u on u.id=1 and u.disabled_at is null where s.id=1 order by g.consented_at desc limit 1 for update of s,c,g`,
      [identity.integrationId],
    );
    const live = authorization.rows[0];
    if (!live || !live.access_enabled || !live.writes_enabled || live.client_revoked_at || live.grant_revoked_at || live.client_id !== identity.oauthClientId) return undefined;
    await this.assertExactActionTokenBinding(transaction, identity, live.provider_grant_id);
    return live;
  }

  private assertActionAuthorizationCurrent(action: McpActionRow, identity: McpActionTokenIdentity, live: LiveActionAuthorization): void {
    if (action.owner_admin_id !== live.owner_admin_id || action.grant_version !== live.grant_version ||
      action.owner_access_generation !== live.authorization_generation || action.write_gate_generation !== live.write_generation ||
      action.required_scopes.some((scope) => !live.grant_scopes.includes(scope) || !identity.scopes.includes(scope))) {
      throw new ConflictException({ code: "MCP_ACTION_AUTHORIZATION_CHANGED" });
    }
  }

  async findActionByIdempotency(ownerAdminId: number, integrationId: string, oauthClientId: string, capability: string, idempotencyKey: string, requestDigest: string): Promise<McpActionRow | undefined> {
    const result = await this.db().query<McpActionRow>(
      `select * from mcp_actions where owner_admin_id=$1 and integration_id=$2 and capability=$3 and idempotency_key=$4`,
      [ownerAdminId, integrationId, capability, idempotencyKey],
    );
    const action = result.rows[0];
    if (!action) return undefined;
    if (action.oauth_client_id !== oauthClientId || action.request_digest !== requestDigest) throw new ConflictException({ code: "MCP_ACTION_IDEMPOTENCY_CONFLICT" });
    return action;
  }

  async beginActionExecution(transaction: McpWriteTransaction, identity: { actionId: string; integrationId: string; oauthClientId: string; scopes: readonly string[] } & McpExecutionTokenBinding): Promise<McpActionRow> {
    await transactionQuery(transaction, "select pg_advisory_xact_lock($1,hashtext($2))", [MCP_CLIENT_LOCK_NAMESPACE, identity.integrationId]);
    const live = await this.lockCurrentActionAuthorization(transaction, identity);
    if (!live) throw new ConflictException({ code: "MCP_ACTION_AUTHORIZATION_CHANGED" });
    const rows = await transactionQuery<McpActionRow>(transaction,
      `select * from mcp_actions where id=$1 and integration_id=$2 and oauth_client_id=$3 for update`,
      [identity.actionId, identity.integrationId, identity.oauthClientId],
    );
    const action = rows.rows[0];
    if (!action) throw new ConflictException({ code: "MCP_ACTION_UNAVAILABLE" });
    if (["committed", "rejected", "expired", "stale", "failed", "uncertain", "revoked"].includes(action.status)) {
      throw new ConflictException({ code: "MCP_ACTION_ALREADY_TERMINAL" });
    }
    const actionExpiry = await transactionQuery<{ valid: boolean }>(transaction,
      "select expires_at>clock_timestamp() as valid from mcp_actions where id=$1", [action.id],
    );
    if (actionExpiry.rows[0]?.valid !== true) throw new ConflictException({ code: "MCP_ACTION_EXPIRED" });
    this.assertActionAuthorizationCurrent(action, identity, live);
    const delegated = action.authorization_basis === "integration_delegated" && action.status === "pending" && identity.scopes.includes("actions:delegate") && action.required_scopes.includes("actions:delegate");
    if (action.risk === "routine" ? action.status !== "pending" : !(action.status === "approved" || delegated)) {
      throw new ConflictException({ code: "MCP_ACTION_APPROVAL_REQUIRED" });
    }
    if (action.risk !== "routine" && !delegated && (!action.approval_owner_admin_id || !action.approved_at || action.verification_evidence?.method !== "fresh_password_totp" || typeof action.verification_evidence.verifiedAt !== "string")) throw new ConflictException({ code: "MCP_ACTION_APPROVAL_REQUIRED" });
    const changed = await transactionQuery<McpActionRow>(transaction,
      `update mcp_actions set status='executing',execution_started_at=clock_timestamp(),updated_at=clock_timestamp()
       where id=$1 and status=$2 returning *`, [action.id, action.status],
    );
    const executing = changed.rows[0];
    if (!executing) throw new ConflictException({ code: "MCP_ACTION_ALREADY_CLAIMED" });
    await transactionQuery(transaction,
      `insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
       values($1,'integration',$2,$3,$4,'execution_started','succeeded',$5::jsonb,(select execution_started_at from mcp_actions where id=$1))`,
      [action.id, identity.integrationId, identity.oauthClientId, action.capability, JSON.stringify({ authorizationBasis: action.authorization_basis })],
    );
    return executing;
  }

  async completeActionExecution(transaction: McpWriteTransaction, action: McpActionRow, result: unknown, tokenBinding: McpExecutionTokenBinding): Promise<void> {
    if (typeof result !== "object" || result === null || Array.isArray(result)) throw new ConflictException({ code: "MCP_ACTION_RESULT_INVALID" });
    const safeResult = JSON.stringify(result);
    const completed = await transactionQuery<McpActionRow>(transaction,
      `update mcp_actions set status='committed',outcome='committed',safe_result=$2::jsonb,
        execution_finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=$1 and status='executing'
          and expires_at>clock_timestamp() and exists(select 1 from mcp_oauth_records t where t.model='AccessToken'
            and t.record_id=$3 and t.grant_id=$4 and t.expires_at>clock_timestamp())
          and exists(select 1 from mcp_oauth_records g where g.model='Grant' and g.record_id=$5 and (g.expires_at is null or g.expires_at>clock_timestamp())) returning *`,
      [action.id, safeResult, tokenBinding.accessTokenRecordId, tokenBinding.providerGrantId, tokenBinding.providerGrantRecordId],
    );
    if (!completed.rows[0]) {
      const state = await transactionQuery<{ action_valid: boolean; token_valid: boolean; grant_valid: boolean }>(transaction,
        `select exists(select 1 from mcp_actions a where a.id=$1 and a.status='executing' and a.expires_at>clock_timestamp()) as action_valid,
          exists(select 1 from mcp_oauth_records t where t.model='AccessToken' and t.record_id=$2 and t.grant_id=$3 and t.expires_at>clock_timestamp()) as token_valid,
          exists(select 1 from mcp_oauth_records g where g.model='Grant' and g.record_id=$4 and (g.expires_at is null or g.expires_at>clock_timestamp())) as grant_valid`,
        [action.id, tokenBinding.accessTokenRecordId, tokenBinding.providerGrantId, tokenBinding.providerGrantRecordId],
      );
      if (state.rows[0]?.action_valid !== true) throw new ConflictException({ code: "MCP_ACTION_EXPIRED" });
      if (state.rows[0]?.token_valid !== true) throw new ConflictException({ code: "MCP_ACTION_ACCESS_TOKEN_INVALID" });
      if (state.rows[0]?.grant_valid !== true) throw new ConflictException({ code: "MCP_ACTION_PROVIDER_GRANT_REVOKED" });
      throw new ConflictException({ code: "MCP_ACTION_STATE_CONFLICT" });
    }
    await transactionQuery(transaction,
      `insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
       values($1,'integration',$2,$3,$4,'committed','succeeded',$5::jsonb,(select execution_finished_at from mcp_actions where id=$1))`,
      [action.id, action.integration_id, action.oauth_client_id, action.capability, JSON.stringify({ resultKeys: Object.keys(result as Record<string, unknown>), authorizationBasis: action.authorization_basis })],
    );
  }

  async recordStaleClassificationFailure(actionId: string, identity: McpActionTokenIdentity, safeFailureCode: string): Promise<McpActionRow | undefined> {
    if (!/^[A-Z0-9_]{1,80}$/.test(safeFailureCode)) throw new ConflictException({ code: "MCP_ACTION_FAILURE_CODE_INVALID" });
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      await connection.query("select pg_advisory_xact_lock($1,hashtext($2))", [MCP_CLIENT_LOCK_NAMESPACE, identity.integrationId]);
      const transaction: McpWriteTransaction = { kind: "postgres", handle: connection };
      const live = await this.lockCurrentActionAuthorization(transaction, identity);
      if (!live) throw new ConflictException({ code: "MCP_ACTION_AUTHORIZATION_CHANGED" });
      const found = await transactionQuery<McpActionRow>(transaction,
        `select * from mcp_actions where id=$1 and integration_id=$2 and oauth_client_id=$3 for update`,
        [actionId, identity.integrationId, identity.oauthClientId],
      );
      const action = found.rows[0];
      if (!action) { await connection.query("commit"); return undefined; }
      this.assertActionAuthorizationCurrent(action, identity, live);
      if (["committed", "rejected", "expired", "stale", "failed", "uncertain", "revoked"].includes(action.status)) {
        await connection.query("commit");
        return action;
      }
      if (action.status !== "pending" && action.status !== "approved") {
        await connection.query("commit");
        return action;
      }
      const expired = await transactionQuery<McpActionRow>(transaction,
        `update mcp_actions set status='expired',normalized_arguments=null,safe_failure_code='MCP_ACTION_EXPIRED',
          execution_finished_at=clock_timestamp(),updated_at=clock_timestamp()
         where id=$1 and status in ('pending','approved') and expires_at<=clock_timestamp() returning *`, [actionId],
      );
      if (expired.rows[0]) {
        await transactionQuery(transaction,
          `insert into mcp_action_events(action_id,actor_type,owner_admin_id,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
           values($1,'system',$2,$3,$4,$5,'expired','succeeded','{}'::jsonb,clock_timestamp())`,
          [actionId, action.owner_admin_id, action.integration_id, action.oauth_client_id, action.capability],
        );
        await connection.query("commit");
        return expired.rows[0];
      }
      const changed = await transactionQuery<McpActionRow>(transaction,
        `update mcp_actions set status='stale',safe_failure_code=$2,execution_finished_at=clock_timestamp(),updated_at=clock_timestamp()
         where id=$1 and status in ('pending','approved') and expires_at>clock_timestamp() returning *`, [actionId, safeFailureCode],
      );
      const stale = changed.rows[0];
      if (stale) await transactionQuery(transaction,
        `insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
         values($1,'integration',$2,$3,$4,'stale','denied',$5::jsonb,clock_timestamp())`,
        [stale.id, identity.integrationId, identity.oauthClientId, stale.capability, JSON.stringify({ code: safeFailureCode })],
      );
      await connection.query("commit");
      return stale ?? action;
    } catch (error) { await connection.query("rollback").catch(() => undefined); throw error; }
    finally { connection.release(); }
  }

  async recordActionFailure(actionId: string, state: "stale" | "failed" | "expired", safeFailureCode: string): Promise<void> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const updated = await connection.query<McpActionRow>(
        `update mcp_actions set status=$2,outcome=case when $2='failed' then 'failed' else null end,safe_failure_code=$3,execution_finished_at=clock_timestamp(),updated_at=clock_timestamp()
         where id=$1 and status in ('pending','approved','executing') and ($2<>'expired' or expires_at<=clock_timestamp()) returning *`, [actionId, state, safeFailureCode],
      );
      const action = updated.rows[0];
      if (action) await connection.query(
        `insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
         values($1,'integration',$2,$3,$4,$5,$6,$7::jsonb,clock_timestamp())`,
        [action.id, action.integration_id, action.oauth_client_id, action.capability, state, state === "failed" ? "failed" : "denied", JSON.stringify({ code: safeFailureCode })],
      );
      await connection.query("commit");
    } catch (error) { await connection.query("rollback").catch(() => undefined); throw error; }
    finally { connection.release(); }
  }

  async decideAction(actionId: string, ownerAdminId: number, decision: "approved" | "rejected", verificationEvidence: Record<string, unknown>): Promise<McpActionRow | undefined> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      const found = await connection.query<McpActionRow>("select * from mcp_actions where id=$1 and owner_admin_id=$2 for update", [actionId, ownerAdminId]);
      const action = found.rows[0];
      if (!action) { await connection.query("commit"); return undefined; }
      if (action.status !== "pending") { await connection.query("commit"); return action; }
      if (action.risk !== "sensitive") {
        const expired = await connection.query<McpActionRow>(
          `update mcp_actions set status='expired',normalized_arguments=null,safe_failure_code='MCP_ACTION_EXPIRED',updated_at=clock_timestamp()
           where id=$1 and owner_admin_id=$2 and status='pending' and expires_at<=clock_timestamp() returning *`, [actionId, ownerAdminId],
        );
        if (expired.rows[0]) {
          const row = expired.rows[0];
          await connection.query("insert into mcp_action_events(action_id,actor_type,owner_admin_id,integration_id,oauth_client_id,capability,event,outcome,created_at) values($1,'system',$2,$3,$4,$5,'expired','succeeded',clock_timestamp())", [row.id, ownerAdminId, row.integration_id, row.oauth_client_id, row.capability]);
          await connection.query("commit");
          return row;
        }
        throw new ConflictException({ code: "MCP_ACTION_APPROVAL_NOT_REQUIRED" });
      }
      const updated = await connection.query<McpActionRow>(
        `update mcp_actions set status=$2::varchar,authorization_basis=case when $2::varchar='approved' then 'owner_verified' else authorization_basis end,
          approval_owner_admin_id=case when $2::varchar='approved' then $3::smallint else null end,
          approved_at=case when $2::varchar='approved' then clock_timestamp() else null end,
          verification_evidence=case when $2::varchar='approved' then $4::jsonb else null end,updated_at=clock_timestamp()
         where id=$1 and status='pending' and risk='sensitive' and expires_at>clock_timestamp() returning *`, [actionId, decision, ownerAdminId, JSON.stringify(verificationEvidence)],
      );
      const saved = updated.rows[0];
      if (!saved) {
        const expired = await connection.query<McpActionRow>(
          `update mcp_actions set status='expired',normalized_arguments=null,safe_failure_code='MCP_ACTION_EXPIRED',updated_at=clock_timestamp()
           where id=$1 and owner_admin_id=$2 and status='pending' and expires_at<=clock_timestamp() returning *`, [actionId, ownerAdminId],
        );
        if (expired.rows[0]) {
          const row = expired.rows[0];
          await connection.query("insert into mcp_action_events(action_id,actor_type,owner_admin_id,integration_id,oauth_client_id,capability,event,outcome,created_at) values($1,'system',$2,$3,$4,$5,'expired','succeeded',clock_timestamp())", [row.id, ownerAdminId, row.integration_id, row.oauth_client_id, row.capability]);
          await connection.query("commit");
          return row;
        }
        await connection.query("commit");
        return (await connection.query<McpActionRow>("select * from mcp_actions where id=$1 and owner_admin_id=$2", [actionId, ownerAdminId])).rows[0];
      }
      if (saved) await connection.query(
        `insert into mcp_action_events(action_id,actor_type,owner_admin_id,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
         values($1,'owner',$2,$3,$4,$5,$6,'succeeded',$7::jsonb,clock_timestamp())`,
        [saved.id, ownerAdminId, saved.integration_id, saved.oauth_client_id, saved.capability, decision, JSON.stringify(decision === "approved" ? { verificationMethod: verificationEvidence.method ?? "fresh_password_totp" } : {})],
      );
      await connection.query("commit");
      return saved;
    } catch (error) { await connection.query("rollback").catch(() => undefined); throw error; }
    finally { connection.release(); }
  }

  async rejectDelegatedAction(actionId: string, integrationId: string, oauthClientId: string, scopes: readonly string[], tokenBinding: McpExecutionTokenBinding): Promise<McpActionRow | undefined> {
    if (!scopes.includes("actions:delegate")) return undefined;
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      await connection.query("select pg_advisory_xact_lock($1,hashtext($2))", [MCP_CLIENT_LOCK_NAMESPACE, integrationId]);
      const tokenIdentity = { integrationId, oauthClientId, scopes, ...tokenBinding };
      const live = await this.lockCurrentActionAuthorization({ kind: "postgres", handle: connection }, tokenIdentity);
      if (!live) {
        await connection.query("rollback"); return undefined;
      }
      const found = await connection.query<McpActionRow>("select * from mcp_actions where id=$1 and integration_id=$2 and oauth_client_id=$3 for update", [actionId, integrationId, oauthClientId]);
      const action = found.rows[0];
      if (!action || action.authorization_basis !== "integration_delegated" ||
        !live.grant_scopes.includes("actions:delegate") || !scopes.includes("actions:delegate")) {
        await connection.query("rollback"); return undefined;
      }
      this.assertActionAuthorizationCurrent(action, tokenIdentity, live);
      if (action.status === "rejected") { await connection.query("commit"); return action; }
      if (action.status !== "pending") { await connection.query("rollback"); return undefined; }
      const updated = await connection.query<McpActionRow>(
        `update mcp_actions set status='rejected',safe_failure_code=null,updated_at=clock_timestamp()
         where id=$1 and status='pending' and expires_at>clock_timestamp() returning *`, [actionId],
      );
      const saved = updated.rows[0];
      if (!saved) {
        const expired = await connection.query<McpActionRow>(
          `update mcp_actions set status='expired',normalized_arguments=null,safe_failure_code='MCP_ACTION_EXPIRED',updated_at=clock_timestamp()
           where id=$1 and status='pending' and expires_at<=clock_timestamp() returning *`, [actionId],
        );
        if (expired.rows[0]) {
          await connection.query("insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,details,created_at) values($1,'system',$2,$3,$4,'expired','succeeded','{}'::jsonb,clock_timestamp())", [actionId, integrationId, oauthClientId, action.capability]);
          await connection.query("commit"); return expired.rows[0];
        }
        await connection.query("rollback"); return undefined;
      }
      if (saved) await connection.query("insert into mcp_action_events(action_id,actor_type,integration_id,oauth_client_id,capability,event,outcome,details) values($1,'integration',$2,$3,$4,'rejected','succeeded',$5::jsonb)", [saved.id, integrationId, oauthClientId, saved.capability, JSON.stringify({ authorizationBasis: "integration_delegated", decisionSource: "integration_request" })]);
      await connection.query("commit");
      return saved;
    } catch (error) { await connection.query("rollback").catch(() => undefined); throw error; }
    finally { connection.release(); }
  }

  async ownerAction(actionId: string, ownerAdminId: number): Promise<McpActionRow | undefined> {
    const result = await this.db().query<McpActionRow>(
      `select a.*,c.client_name from mcp_actions a join mcp_clients c on c.id=a.integration_id where a.id=$1 and a.owner_admin_id=$2`, [actionId, ownerAdminId],
    );
    return result.rows[0];
  }

  async pendingActions(ownerAdminId: number, limit = 50): Promise<McpActionRow[]> {
    const result = await this.db().query<McpActionRow>(
      `select a.*,c.client_name from mcp_actions a join mcp_clients c on c.id=a.integration_id where a.owner_admin_id=$1 and a.status='pending' and a.risk='sensitive' order by a.created_at desc limit $2`, [ownerAdminId, Math.min(100, Math.max(1, limit))],
    );
    return result.rows;
  }

  async ownerActionActivity(ownerAdminId: number, limit = 50): Promise<McpOwnerActionEvent[]> {
    const result = await this.db().query<McpOwnerActionEvent>(
      `select e.event as action,e.outcome,e.created_at as occurred_at,c.client_name,
         jsonb_build_object('actionId',a.id,'capability',a.capability,'target',a.operation_target,'risk',a.risk,'status',a.status,
           'authorizationBasis',a.authorization_basis,'actorType',e.actor_type,'decisionSource',e.details->>'decisionSource') as details
       from mcp_action_events e join mcp_actions a on a.id=e.action_id join mcp_clients c on c.id=a.integration_id
       where a.owner_admin_id=$1
       order by e.created_at desc,
         case e.event when 'committed' then 8 when 'failed' then 7 when 'uncertain' then 7 when 'stale' then 7
           when 'expired' then 6 when 'revoked' then 6 when 'approved' then 5 when 'rejected' then 5
           when 'execution_started' then 2 when 'proposed' then 1 else 0 end desc,
         e.id desc limit $2`,
      [ownerAdminId, Math.min(100, Math.max(1, limit))],
    );
    return result.rows;
  }

  async cleanupExpiredActions(): Promise<void> {
    const connection = await this.db().connect();
    try {
      await connection.query("begin");
      await connection.query(
        `with expired as (
           update mcp_actions set status='expired',normalized_arguments=null,safe_failure_code='MCP_ACTION_EXPIRED',updated_at=clock_timestamp()
           where status in ('pending','approved') and expires_at<=clock_timestamp()
           returning id,owner_admin_id,integration_id,oauth_client_id,capability
         )
         insert into mcp_action_events(action_id,actor_type,owner_admin_id,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
         select id,'system',owner_admin_id,integration_id,oauth_client_id,capability,'expired','succeeded','{}'::jsonb,clock_timestamp() from expired`,
      );
      await connection.query(
        `update mcp_actions set normalized_arguments=null,updated_at=clock_timestamp()
         where status in ('rejected','expired','stale','failed','uncertain','revoked','committed')
           and normalized_arguments is not null and coalesce(execution_finished_at,approved_at,created_at)<clock_timestamp()-interval '90 days'`,
      );
      await connection.query("commit");
    } catch (error) { await connection.query("rollback").catch(() => undefined); throw error; }
    finally { connection.release(); }
  }

  private async invalidateUnexecutedActions(connection: PoolClient, reason: string, integrationId?: string, ownerAdminId?: number): Promise<void> {
    const selected = await connection.query<McpActionRow>(
      `select * from mcp_actions where status in ('pending','approved') and ($1::uuid is null or integration_id=$1) for update`,
      [integrationId ?? null],
    );
    if (selected.rows.length === 0) return;
    const ids = selected.rows.map((action) => action.id);
    await connection.query("update mcp_actions set status='revoked',updated_at=clock_timestamp() where id=any($1::uuid[])", [ids]);
    for (const action of selected.rows) await connection.query(
      `insert into mcp_action_events(action_id,actor_type,owner_admin_id,integration_id,oauth_client_id,capability,event,outcome,details,created_at)
       values($1,$2,$3,$4,$5,$6,'revoked','succeeded',$7::jsonb,clock_timestamp())`,
      [action.id, ownerAdminId ? "owner" : "system", ownerAdminId ?? null, action.integration_id, action.oauth_client_id, action.capability, JSON.stringify({ reason })],
    );
  }

  async actionStatusForClient(actionId: string, integrationId: string, oauthClientId: string): Promise<{
    id: string; capability: string; status: McpActionState; risk: string; outcome: string | null;
    safeResult: Record<string, unknown> | null; safeFailureCode: string | null; expiresAt: Date;
    createdAt: Date; updatedAt: Date; requiredScopes: string[];
  } | undefined> {
    const result = await this.db().query<{
      id: string; capability: string; status: McpActionState; risk: string; outcome: string | null;
      safe_result: Record<string, unknown> | null; safe_failure_code: string | null; expires_at: Date;
      created_at: Date; updated_at: Date; required_scopes: string[];
    }>(
      `select id,capability,status,risk,outcome,safe_result,safe_failure_code,expires_at,created_at,updated_at,required_scopes
       from mcp_actions where id=$1 and integration_id=$2 and oauth_client_id=$3`, [actionId, integrationId, oauthClientId],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      id: row.id, capability: row.capability, status: row.status, risk: row.risk, outcome: row.outcome,
      safeResult: row.safe_result, safeFailureCode: row.safe_failure_code, expiresAt: row.expires_at,
      createdAt: row.created_at, updatedAt: row.updated_at, requiredScopes: row.required_scopes,
    };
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
      const result = await connection.query("update mcp_owner_settings set authorization_generation=authorization_generation+case when access_enabled is distinct from $1 then 1 else 0 end,access_enabled=$1,updated_at=clock_timestamp(),updated_by=$2 where id=1", [enabled, adminId]);
      if (result.rowCount !== 1) throw new ServiceUnavailableException();
      if (!enabled) await this.invalidateUnexecutedActions(connection, "owner_access_disabled", undefined, adminId);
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
        await this.invalidateUnexecutedActions(connection, "grant_reconsented", clientRecordId);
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
      await this.invalidateUnexecutedActions(connection, "integration_revoked", clientRecordId);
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
        const revoked = await connection.query<{ id: string }>(
          "update mcp_grants set revoked_at=clock_timestamp(),version=version+1 where client_id=$1 and provider_grant_id=$2 and revoked_at is null",
          [clientRecordId, providerGrantId],
        );
        if ((revoked.rowCount ?? revoked.rows.length) > 0) {
          await this.invalidateUnexecutedActions(connection, "provider_grant_revoked", clientRecordId);
          await connection.query(
            "insert into mcp_audit_events(client_record_id,action,outcome,details) values($1,'authorization.provider_grant_revoked','succeeded',$2::jsonb)",
            [clientRecordId, JSON.stringify({ reason: "provider_reuse_detection" })],
          );
        }
        await connection.query("delete from mcp_oauth_records where grant_id=$1", [providerGrantId]);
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
      await this.invalidateUnexecutedActions(connection, "grant_scopes_changed", clientRecordId);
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
