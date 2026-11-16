import {
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { createHash } from "node:crypto";
import { DATABASE, type Database } from "../database/database.module.js";

export interface PolicyAcceptanceInput {
  acceptedPolicyVersionId: unknown;
  policyAccepted: unknown;
}

export interface AcceptedPolicySnapshot {
  versionId: string;
  content: string;
  acceptedAt: Date;
}

export interface PublishedPolicy {
  versionId: string;
  version: number;
  publishedAt: Date;
  content: string;
}

type PolicyRow = PublishedPolicy;
type AcceptedPolicyRow = PolicyRow & { acceptedAt: string };
type SqlExecutor = Pick<Database, "execute">;
export type PolicyTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export const INITIAL_POLICY_SOURCE_PATH = "docs/business-policy.md";
export const INITIAL_POLICY_SOURCE_COMMIT = "bb51f71413b67dd90f2331c98768c223bd05dd77";
export const INITIAL_POLICY_CONTENT_SHA256 = "8a49586dfced74433b143b398240b7cebde6bb8bb0bbeb158cee27d9e2e7966b";
const POLICY_WRITER_ADVISORY_LOCK = 397397;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class PolicyService {
  constructor(@Inject(DATABASE) private readonly database: Database | undefined) {}

  /** Publicly readable immutable policy currently selected by the singleton pointer. */
  async current(): Promise<PublishedPolicy> {
    const database = this.databaseOrThrow();
    const rows = await database.execute(sql`
      select p.id as "versionId", p.version_number as "version", p.published_at as "publishedAt", p.content
      from active_policy a
      join policy_versions p on p.id = a.policy_version_id
      where a.id = 1
    `);
    const row = rows.rows[0] as unknown as PolicyRow | undefined;
    if (!row) throw new NotFoundException({ code: "ACTIVE_POLICY_NOT_FOUND" });
    return row;
  }

  /**
   * Validate policy acceptance inside the caller's final order transaction.
   * Keep this transaction open through order insertion and commit so the shared
   * active-pointer lock prevents a concurrent publication from making the
   * accepted version stale before the order is durable.
   */
  async validateCheckoutAcceptance(
    tx: PolicyTransaction,
    input: PolicyAcceptanceInput,
  ): Promise<AcceptedPolicySnapshot> {
    if (!input || input.policyAccepted !== true) {
      throw new UnprocessableEntityException({ code: "POLICY_ACCEPTANCE_REQUIRED" });
    }
    if (typeof input.acceptedPolicyVersionId !== "string" || !UUID_PATTERN.test(input.acceptedPolicyVersionId)) {
      throw new UnprocessableEntityException({ code: "POLICY_VERSION_INVALID" });
    }

    // Do not join policy_versions in this locking statement. READ COMMITTED
    // rechecks the locked active_policy row after waiting; a second statement
    // then sees the version referenced by that returned pointer.
    const pointerRows = await this.query<{ policy_version_id: string }>(
      tx,
      "select policy_version_id from active_policy where id = 1 for share",
    );
    const pointer = pointerRows[0];
    if (!pointer) throw new ServiceUnavailableException({ code: "ACTIVE_POLICY_UNAVAILABLE" });

    const policyRows = await this.query<AcceptedPolicyRow>(
      tx,
      `select id as "versionId", version_number as "version", published_at as "publishedAt", content,
              clock_timestamp()::text as "acceptedAt"
       from policy_versions where id = $1`,
      [pointer.policy_version_id],
    );
    const active = policyRows[0];
    if (!active) throw new ServiceUnavailableException({ code: "ACTIVE_POLICY_UNAVAILABLE" });

    if (active.versionId !== input.acceptedPolicyVersionId.toLowerCase()) {
      throw new ConflictException({
        code: "POLICY_VERSION_STALE",
        currentPolicy: { versionId: active.versionId, version: active.version },
      });
    }

    const acceptedAt = new Date(active.acceptedAt);
    if (!Number.isFinite(acceptedAt.getTime())) throw new InternalServerErrorException();
    return { versionId: active.versionId, content: active.content, acceptedAt };
  }

  /**
   * Activate the one approved initial copy from the controlled setup command.
   * Input bytes must be UTF-8 text with CRLF normalized to LF; no trimming is
   * performed. The pinned source revision/hash prevents a deployment from
   * silently publishing an edited policy.
   */
  async activateInitialPolicy(content: string): Promise<{
    versionId: string;
    version: 1;
    outcome: "activated" | "already_active" | "already_published_superseded";
  }> {
    const canonicalContent = normalizePolicyLineEndings(content);
    const contentSha256 = sha256(canonicalContent);
    if (contentSha256 !== INITIAL_POLICY_CONTENT_SHA256) {
      throw new ConflictException({ code: "INITIAL_POLICY_SOURCE_MISMATCH" });
    }

    const database = this.databaseOrThrow();
    return database.transaction(async (tx) => {
      await tx.execute(sql`set transaction isolation level read committed`);
      await this.lockPolicyWriter(tx);
      const [versionOne] = await this.query<{
        id: string;
        version_number: number;
        content: string;
        content_sha256: string;
      }>(tx, "select id, version_number, content, content_sha256 from policy_versions where version_number = 1");
      const [active] = await this.query<{ policy_version_id: string }>(
        tx,
        "select policy_version_id from active_policy where id = 1 for update",
      );

      if (versionOne) {
        if (versionOne.content !== canonicalContent || versionOne.content_sha256 !== contentSha256) {
          throw new ConflictException({ code: "INITIAL_POLICY_VERSION_MISMATCH" });
        }
        if (active?.policy_version_id === versionOne.id) {
          return { versionId: versionOne.id, version: 1, outcome: "already_active" };
        }
        if (active) return { versionId: versionOne.id, version: 1, outcome: "already_published_superseded" };
        throw new ConflictException({ code: "INITIAL_POLICY_VERSION_INCONSISTENT" });
      }
      if (active) throw new ConflictException({ code: "INITIAL_POLICY_ALREADY_SUPERSEDED" });

      const existingVersions = await this.query<{ id: string }>(tx, "select id from policy_versions limit 1");
      if (existingVersions.length > 0) throw new ConflictException({ code: "INITIAL_POLICY_ALREADY_SUPERSEDED" });

      const [published] = await this.query<{ id: string }>(
        tx,
        `insert into policy_versions(version_number, content, content_sha256, published_by)
         values (1, $1, $2, null) returning id`,
        [canonicalContent, contentSha256],
      );
      if (!published) throw new InternalServerErrorException();
      await this.query(
        tx,
        `insert into active_policy(id, policy_version_id, activated_by)
         values (1, $1, null)`,
        [published.id],
      );
      await this.writeAudit(tx, "policy.initial_version_published", published.id, {
        version: 1,
        sourcePath: INITIAL_POLICY_SOURCE_PATH,
        sourceCommit: INITIAL_POLICY_SOURCE_COMMIT,
        contentSha256,
      });
      await this.writeAudit(tx, "policy.initial_version_activated", published.id, {
        version: 1,
        sourcePath: INITIAL_POLICY_SOURCE_PATH,
        sourceCommit: INITIAL_POLICY_SOURCE_COMMIT,
        contentSha256,
      });
      return { versionId: published.id, version: 1, outcome: "activated" };
    });
  }

  /**
   * Create and activate a new immutable published version for a future
   * authorized COD-407 caller. This method deliberately has no HTTP route or
   * authentication bypass; the caller must authorize before invoking it and
   * include its authenticated actor ID.
   */
  async publishVersionInTransaction(
    tx: PolicyTransaction,
    content: string,
    actorAdminId: number,
  ): Promise<PublishedPolicy> {
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new UnprocessableEntityException({ code: "POLICY_CONTENT_REQUIRED" });
    }
    if (actorAdminId !== 1) {
      throw new UnprocessableEntityException({ code: "POLICY_PUBLISHER_INVALID" });
    }

    await this.lockPolicyWriter(tx);
    const [active] = await this.query<{ policy_version_id: string }>(
      tx,
      "select policy_version_id from active_policy where id = 1 for update",
    );
    if (!active) throw new ConflictException({ code: "INITIAL_POLICY_NOT_ACTIVATED" });
    const [current] = await this.query<{ version_number: number }>(
      tx,
      "select version_number from policy_versions where id = $1",
      [active.policy_version_id],
    );
    if (!current) throw new ConflictException({ code: "ACTIVE_POLICY_UNAVAILABLE" });

    const contentSha256 = sha256(content);
    const [published] = await this.query<PublishedPolicy>(
      tx,
      `insert into policy_versions(version_number, content, content_sha256, published_by)
       values ($1, $2, $3, $4)
       returning id as "versionId", version_number as "version", published_at as "publishedAt", content`,
      [current.version_number + 1, content, contentSha256, actorAdminId],
    );
    if (!published) throw new InternalServerErrorException();
    await this.query(
      tx,
      `update active_policy set policy_version_id = $1, activated_by = $2, activated_at = clock_timestamp()
       where id = 1`,
      [published.versionId, actorAdminId],
    );
    await this.writeAudit(tx, "policy.version_published", published.versionId, {
      version: published.version,
      previousVersionId: active.policy_version_id,
      contentSha256,
    }, actorAdminId);
    await this.writeAudit(tx, "policy.version_activated", published.versionId, {
      version: published.version,
      previousVersionId: active.policy_version_id,
      contentSha256,
    }, actorAdminId);
    return published;
  }

  private async lockPolicyWriter(tx: PolicyTransaction): Promise<void> {
    await tx.execute(sql`select pg_advisory_xact_lock(${POLICY_WRITER_ADVISORY_LOCK})`);
  }

  private async writeAudit(
    tx: SqlExecutor,
    action: string,
    policyVersionId: string,
    details: Record<string, unknown>,
    actorAdminId: number | null = null,
  ): Promise<void> {
    await this.query(
      tx,
      `insert into audit_events(actor_admin_id, action, entity_type, entity_id, details)
       values ($1, $2, 'policy_version', $3, $4::jsonb)`,
      [actorAdminId, action, policyVersionId, JSON.stringify(details)],
    );
  }

  private databaseOrThrow(): Database {
    if (!this.database) throw new InternalServerErrorException();
    return this.database;
  }

  private async query<T>(tx: SqlExecutor, text: string, values: unknown[] = []): Promise<T[]> {
    return (await tx.execute(bindSql(text, values))).rows as T[];
  }
}

function normalizePolicyLineEndings(content: string): string {
  if (typeof content !== "string") throw new ConflictException({ code: "INITIAL_POLICY_SOURCE_INVALID" });
  return content.replace(/\r\n/g, "\n");
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function bindSql(text: string, values: unknown[]): SQL {
  const result = sql.empty();
  const pattern = /\$(\d+)/g;
  let previous = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    result.append(sql.raw(text.slice(previous, match.index)));
    const value = values[Number(match[1]) - 1];
    if (value === undefined) throw new Error("Policy SQL parameter is missing.");
    result.append(sql`${sql.param(value)}`);
    previous = match.index + match[0].length;
  }
  result.append(sql.raw(text.slice(previous)));
  return result;
}
