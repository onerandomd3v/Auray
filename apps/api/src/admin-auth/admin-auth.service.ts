import {
  Injectable,
  Inject,
  Logger,
  HttpException,
  HttpStatus,
  Optional,
  UnauthorizedException,
  ServiceUnavailableException,
  ForbiddenException,
  ConflictException,
} from "@nestjs/common";
import {
  argon2,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { DATABASE_POOL } from "../database/readiness.js";
import type { Pool, PoolClient } from "pg";
import type {
  CatalogueOwnerAuthorizer,
  CatalogueOwnerPrincipal,
} from "../catalogue/owner-auth.js";
import { parseTotpEncryptionKeyring } from "./totp-keyring.js";
export { parseTotpEncryptionKeyring } from "./totp-keyring.js";

const IDLE_TIMEOUT_MINUTES = 12 * 60;
const ARGON_MEMORY_KIB = 19_456;
const ARGON_PASSES = 2;
const ARGON_PARALLELISM = 1;
const CHALLENGE_SECONDS = 5 * 60;

class AccountSecurityEmailEnqueueError extends Error {}
const RECOVERY_GRANT_SECONDS = 15 * 60;
const RECOVERY_CODE_COUNT = 10;
const PASSWORD_RESET_SECONDS = 15 * 60;
const EMAIL_VERIFICATION_SECONDS = 30 * 60;
const BFF_KEYS_ENV = "ADMIN_BFF_KEYS";
const ADMIN_ORIGIN_ENV = "ADMIN_AUTH_ORIGIN";

interface AdminRecord {
  id: number;
  email: string;
  password_hash: string;
  totp_secret_encrypted: string | null;
  totp_enabled_at: Date | null;
  totp_last_step: string | null;
  credential_version: number;
  disabled_at: Date | null;
  mfa_state: "initial_enrollment" | "active" | "recovery_pending";
}
interface ChallengeRecord {
  id: string;
  purpose: "enroll" | "verify" | "recovery";
  pending_totp_secret_encrypted: string | null;
  attempts: number;
  completed_at: Date | null;
  admin_user_id: number;
  credential_version: number;
  csrf_token_hash: string;
}
interface RecoveryGrantRecord {
  id: string;
  pending_totp_secret_encrypted: string;
  requires_password_setup: boolean;
  csrf_token_hash: string;
  attempts: number;
  credential_version: number;
  admin_user_id: number;
}
type AccountSecurityChallengePurpose = "password_reset" | "email_verification";
interface AccountSecurityChallengeRecord {
  id: string;
  admin_user_id: number;
  token_hash: string;
  token_key_id: string;
  purpose: AccountSecurityChallengePurpose;
  target_email: string;
  credential_version: number;
  attempts: number;
}
export interface AuthRequest {
  headers: Record<string, string | string[] | undefined>;
  method: string;
}

export function requireTrustedClientId(
  request: AuthRequest,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!verifyBffHeaders(request, env)) throw new UnauthorizedException();
  const value = oneHeader(request, "x-auray-client-id");
  if (!value) throw new ServiceUnavailableException();
  const decoded = decodeBase64Url(value);
  if (!decoded || decoded.length !== 32) throw new UnauthorizedException();
  return value;
}
export interface AdminCredential {
  adminId: number;
  email: string;
  sessionId: string;
  csrfTokenHash: string;
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}
export function hashAdminCredential(value: string): string {
  return hash(value);
}
function deriveArgon(message: Buffer, nonce: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    argon2(
      "argon2id",
      {
        message,
        nonce,
        parallelism: ARGON_PARALLELISM,
        tagLength: 32,
        memory: ARGON_MEMORY_KIB,
        passes: ARGON_PASSES,
      },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await deriveArgon(Buffer.from(password, "utf8"), salt);
  return `$argon2id$v=19$m=${ARGON_MEMORY_KIB},t=${ARGON_PASSES},p=${ARGON_PARALLELISM}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}
export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const match =
    /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(
      stored,
    );
  if (
    !match ||
    Number(match[1]) !== ARGON_MEMORY_KIB ||
    Number(match[2]) !== ARGON_PASSES ||
    Number(match[3]) !== ARGON_PARALLELISM
  )
    return false;
  const expected = Buffer.from(match[5]!, "base64url");
  const actual = await deriveArgon(
    Buffer.from(password, "utf8"),
    Buffer.from(match[4]!, "base64url"),
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function decodeBase64Url(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  const result = Buffer.from(value, "base64url");
  return result.toString("base64url") === value ? result : undefined;
}
export function parseBffKeyring(
  value: string | undefined,
): Map<string, Buffer> {
  if (!value) return new Map();
  try {
    const entries = Object.entries(
      JSON.parse(value) as Record<string, unknown>,
    );
    if (entries.length < 1 || entries.length > 2) return new Map();
    const keys = new Map<string, Buffer>();
    for (const [id, encoded] of entries) {
      if (
        !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(id) ||
        typeof encoded !== "string"
      )
        return new Map();
      const key = decodeBase64Url(encoded);
      if (!key || key.length !== 32) return new Map();
      keys.set(id, key);
    }
    return keys;
  } catch {
    return new Map();
  }
}
function oneHeader(request: AuthRequest, name: string): string | undefined {
  const value = request.headers[name];
  if (typeof value !== "string") return undefined;
  const count = (request.headers as Record<string, unknown>)[name];
  if (Array.isArray(count)) return undefined;
  return value;
}
export function verifyBffHeaders(
  request: AuthRequest,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const id = oneHeader(request, "x-auray-bff-key-id");
  const presented = oneHeader(request, "x-auray-bff-key");
  const keys = parseBffKeyring(env[BFF_KEYS_ENV]);
  const expected = id ? keys.get(id) : undefined;
  const decoded = presented ? decodeBase64Url(presented) : undefined;
  if (!expected || !decoded || decoded.length !== 32) {
    const dummy = Buffer.alloc(32);
    timingSafeEqual(dummy, dummy);
    return false;
  }
  return timingSafeEqual(expected, decoded);
}

function base32Encode(input: Buffer): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}
function base32Decode(text: string): Buffer | undefined {
  const clean = text.toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]+$/.test(clean)) return undefined;
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of clean) {
    value =
      (value << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
function totpAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", secret).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  const binary = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return binary.toString().padStart(6, "0");
}
export function matchingTotpStep(
  secretBase32: string,
  code: string,
  nowMs = Date.now(),
): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const secret = base32Decode(secretBase32);
  if (!secret || secret.length < 20) return undefined;
  const current = Math.floor(nowMs / 30_000);
  for (const step of [current - 1, current, current + 1]) {
    if (step < 0) continue;
    const expected = Buffer.from(totpAt(secret, step));
    const supplied = Buffer.from(code);
    if (timingSafeEqual(expected, supplied)) return step;
  }
  return undefined;
}

export function encryptTotpSecret(secret: string, env: NodeJS.ProcessEnv): string {
  const keyring = parseTotpEncryptionKeyring(
    env.ADMIN_AUTH_ENCRYPTION_KEYS,
    env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
  );
  const keyId = keyring?.activeKeyId;
  const key = keyId ? keyring?.keys.get(keyId) : undefined;
  if (!keyId || !key) throw new ServiceUnavailableException();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  return [keyId, iv, cipher.getAuthTag(), ciphertext]
    .map((part) =>
      typeof part === "string" ? part : part.toString("base64url"),
    )
    .join(".");
}
function decryptTotpSecret(value: string, env: NodeJS.ProcessEnv): string {
  const [keyId, ivPart, tagPart, dataPart] = value.split(".");
  const keyring = parseTotpEncryptionKeyring(
    env.ADMIN_AUTH_ENCRYPTION_KEYS,
    env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
  );
  const key = keyId ? keyring?.keys.get(keyId) : undefined;
  const iv = ivPart ? decodeBase64Url(ivPart) : undefined;
  const tag = tagPart ? decodeBase64Url(tagPart) : undefined;
  const data = dataPart ? decodeBase64Url(dataPart) : undefined;
  if (!key || !iv || iv.length !== 12 || !tag || tag.length !== 16 || !data)
    throw new ServiceUnavailableException();
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
}

export function assertAdminOrigin(
  request: AuthRequest,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const expected = env[ADMIN_ORIGIN_ENV];
  const origin = oneHeader(request, "origin");
  if (!expected || !origin || origin !== expected)
    throw new ForbiddenException();
  try {
    const parsed = new URL(expected);
    if (
      parsed.origin !== expected ||
      (parsed.protocol !== "https:" && env.NODE_ENV === "production")
    )
      throw new Error();
  } catch {
    throw new ServiceUnavailableException();
  }
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}
export function generateTotpUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Auray:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=Auray&algorithm=SHA1&digits=6&period=30`;
}

@Injectable()
export class AdminAuthService implements CatalogueOwnerAuthorizer {
  private readonly logger = new Logger(AdminAuthService.name);
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool | undefined,
    @Optional() private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private db(): Pool {
    if (!this.pool) throw new ServiceUnavailableException();
    return this.pool;
  }
  private async transaction<T>(
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.db().connect();
    try {
      await client.query("begin");
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }
  private async rateLimit(key: string, maximum = 5): Promise<void> {
    const bucketHash = hash(key);
    const result = await this.db().query<{ attempt_count: number }>(
      `with bucket as (select to_timestamp(floor(extract(epoch from clock_timestamp()) / 900) * 900) as started)
       insert into admin_auth_rate_limits (bucket_hash, window_started_at, attempt_count)
       select $1, started, 1 from bucket
       on conflict (bucket_hash, window_started_at) do update set attempt_count = admin_auth_rate_limits.attempt_count + 1
       returning attempt_count`,
      [bucketHash],
    );
    await this.db().query(
      "delete from admin_auth_rate_limits where window_started_at < now() - interval '2 hours'",
    );
    if ((result.rows[0]?.attempt_count ?? 99) > maximum)
      throw new HttpException("Rate limited.", HttpStatus.TOO_MANY_REQUESTS);
  }
  private checkPasswordShape(password: string): void {
    if (password.length < 8 || password.length > 256)
      throw new UnauthorizedException();
  }
  private async matchPassword(
    password: string,
    user: AdminRecord | undefined,
  ): Promise<boolean> {
    if (user) return verifyPassword(password, user.password_hash);
    await hashPassword(password);
    return false;
  }

  async login(
    emailInput: string,
    password: string,
    request: AuthRequest,
  ): Promise<Record<string, unknown>> {
    assertAdminOrigin(request, this.env);
    const clientId = requireTrustedClientId(request, this.env);
    const email = emailInput.trim().toLowerCase();
    this.checkPasswordShape(password);
    if (!/^[^\s@]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/.test(email))
      throw new UnauthorizedException();
    await Promise.all([
      this.rateLimit(`login-client|${clientId}`, 5),
      this.rateLimit("login-account|1", 60),
    ]);
    const result = await this.db().query<AdminRecord>(
      "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 and email=$1",
      [email],
    );
    const user = result.rows[0];
    const valid = await this.matchPassword(password, user);
    if (!valid || !user || user.disabled_at) {
      await this.audit(
        "admin.login_failed",
        "admin_user",
        "1",
        { reason: "credentials" },
        null,
      );
      throw new UnauthorizedException();
    }
    const challenge = randomBytes(32).toString("base64url");
    const challengeCsrf = randomBytes(32).toString("base64url");
    const purpose =
      user.mfa_state === "initial_enrollment"
        ? "enroll"
        : user.mfa_state === "recovery_pending"
          ? "recovery"
          : "verify";
    const plainSecret = purpose === "enroll" ? generateTotpSecret() : undefined;
    const pendingEncrypted = plainSecret
      ? encryptTotpSecret(plainSecret, this.env)
      : null;
    await this.transaction(async (client) => {
      await client.query(
      `insert into admin_auth_challenges (token_hash,purpose,pending_totp_secret_encrypted,credential_version,csrf_token_hash,expires_at)
       values ($1,$2,$3,$4,$5,clock_timestamp()+make_interval(secs=>$6))`,
      [
        hash(challenge),
        purpose,
        pendingEncrypted,
        user.credential_version,
        hash(challengeCsrf),
        CHALLENGE_SECONDS,
      ],
      );
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.password_verified','admin_auth_challenge',$1,$2::jsonb)",
        [hash(challenge), JSON.stringify({ purpose })],
      );
    });
    return {
      challengeToken: challenge,
      challengeCsrfToken: challengeCsrf,
      expiresInSeconds: CHALLENGE_SECONDS,
      nextStep: purpose,
      ...(plainSecret
        ? {
            totpSecret: plainSecret,
            provisioningUri: generateTotpUri(plainSecret, user.email),
          }
        : {}),
    };
  }

  async completeChallenge(
    challengeToken: string,
    code: string,
    request: AuthRequest,
  ): Promise<Record<string, unknown>> {
    assertAdminOrigin(request, this.env);
    if (
      challengeToken.length > 128 ||
      !/^[A-Za-z0-9_-]{43}$/.test(challengeToken)
    )
      throw new UnauthorizedException();
    const tokenHash = hash(challengeToken);
    await this.checkChallenge(tokenHash, request);
    const clientId = requireTrustedClientId(request, this.env);
    await Promise.all([
      this.rateLimit(`mfa-client|${clientId}`, 5),
      this.rateLimit("mfa-capacity|1", 60),
    ]);
    const result = await this.transaction(async (client) => {
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at) return null;
      const challengeResult = await client.query<ChallengeRecord>(
        `select c.id,c.purpose,c.pending_totp_secret_encrypted,c.attempts,c.completed_at,c.csrf_token_hash,c.credential_version
         from admin_auth_challenges c
         where c.token_hash=$1 and c.credential_version=$2 and c.expires_at>clock_timestamp() and c.completed_at is null and c.attempts<5 and c.purpose in ('enroll','verify') for update`,
        [tokenHash, owner.credential_version],
      );
      const challenge = challengeResult.rows[0];
      if (!challenge) throw new UnauthorizedException();
      const challengeLifetime = await client.query<{ active: boolean }>(
        "select expires_at>clock_timestamp() as active from admin_auth_challenges where id=$1",
        [challenge.id],
      );
      if (!challengeLifetime.rows[0]?.active) throw new UnauthorizedException();
      const challengeCsrf = oneHeader(request, "x-csrf-token");
      if (
        !challengeCsrf ||
        !/^[A-Za-z0-9_-]{43}$/.test(challengeCsrf) ||
        !timingSafeEqual(
          Buffer.from(challenge.csrf_token_hash),
          Buffer.from(hash(challengeCsrf)),
        )
      )
        throw new ForbiddenException();
      await client.query(
        "update admin_auth_challenges set attempts=attempts+1 where id=$1",
        [challenge.id],
      );
      const enrollment = challenge.purpose === "enroll";
      if (
        (enrollment && owner.mfa_state !== "initial_enrollment") ||
        (!enrollment && owner.mfa_state !== "active")
      )
        return null;
      const secret = enrollment
        ? challenge.pending_totp_secret_encrypted
          ? decryptTotpSecret(challenge.pending_totp_secret_encrypted, this.env)
          : undefined
        : owner.totp_secret_encrypted
          ? decryptTotpSecret(owner.totp_secret_encrypted, this.env)
          : undefined;
      const matchedStep = secret ? matchingTotpStep(secret, code) : undefined;
      if (
        matchedStep === undefined ||
        (enrollment && owner.totp_enabled_at) ||
        (!enrollment &&
          (owner.totp_enabled_at === null ||
            (owner.totp_last_step !== null &&
              BigInt(owner.totp_last_step) >= BigInt(matchedStep))))
      ) {
        await client.query(
          "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.mfa_failed','admin_auth_challenge',$1,'{\"reason\":\"invalid_or_replayed_totp\"}'::jsonb)",
          [challenge.id],
        );
        return null;
      }

      const recoveryCodes = enrollment
        ? Array.from(
            { length: RECOVERY_CODE_COUNT },
            () => `${randomBytes(16).toString("base64url")}`,
          )
        : [];
      if (enrollment) {
        await client.query(
          "update admin_users set totp_secret_encrypted=$1,totp_enabled_at=now(),totp_last_step=$2,mfa_state='active',updated_at=now() where id=1",
          [encryptTotpSecret(secret!, this.env), matchedStep],
        );
        for (const recoveryCode of recoveryCodes)
          await client.query(
            "insert into admin_recovery_codes (admin_user_id,code_hash) values (1,$1)",
            [hash(recoveryCode)],
          );
      } else {
        const changed = await client.query(
          "update admin_users set totp_last_step=$1 where id=1 and (totp_last_step is null or totp_last_step < $1)",
          [matchedStep],
        );
        if (changed.rowCount !== 1) return null;
      }
      await client.query(
        "update admin_auth_challenges set completed_at=now(),pending_totp_secret_encrypted=null where id=$1",
        [challenge.id],
      );
      // A successful fresh MFA verification rotates the sole owner's prior sessions.
      await client.query(
        "update admin_sessions set revoked_at=now() where admin_user_id=1 and revoked_at is null",
      );
      const sessionToken = randomBytes(32).toString("base64url");
      const csrfToken = randomBytes(32).toString("base64url");
      const session = await client.query<{ id: string }>(
        `insert into admin_sessions (admin_user_id,token_hash,csrf_token_hash,credential_version,expires_at)
         values (1,$1,$2,$3,now()+make_interval(mins=>$4)) returning id`,
        [
          hash(sessionToken),
          hash(csrfToken),
          owner.credential_version,
          IDLE_TIMEOUT_MINUTES,
        ],
      );
      await client.query(
        `insert into audit_events (actor_admin_id,action,entity_type,entity_id,details)
         values (1,$1,'admin_session',$2,$3::jsonb)`,
        [
          enrollment ? "admin.mfa_enrolled" : "admin.login_succeeded",
          session.rows[0]!.id,
          JSON.stringify({ recoveryCodeCount: recoveryCodes.length }),
        ],
      );
      return {
        sessionToken,
        csrfToken,
        idleTimeoutSeconds: IDLE_TIMEOUT_MINUTES * 60,
        ...(enrollment ? { recoveryCodes } : {}),
      };
    });
    if (!result) throw new UnauthorizedException();
    return result;
  }

  async completeRecovery(
    challengeToken: string,
    recoveryCode: string,
    request: AuthRequest,
  ): Promise<Record<string, unknown>> {
    assertAdminOrigin(request, this.env);
    if (
      !/^[A-Za-z0-9_-]{43}$/.test(challengeToken) ||
      !/^[A-Za-z0-9_-]{22}$/.test(recoveryCode)
    )
      throw new UnauthorizedException();
    const tokenHash = hash(challengeToken);
    await this.checkChallenge(tokenHash, request);
    const clientId = requireTrustedClientId(request, this.env);
    await Promise.all([
      this.rateLimit(`recovery-client|${clientId}`, 5),
      this.rateLimit("recovery-capacity|1", 60),
    ]);
    const result = await this.transaction(async (client) => {
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at || !["active", "recovery_pending"].includes(owner.mfa_state))
        throw new UnauthorizedException();
      const result = await client.query<ChallengeRecord>(
        `select c.id,c.purpose,c.pending_totp_secret_encrypted,c.attempts,c.completed_at,c.csrf_token_hash,c.credential_version
         from admin_auth_challenges c
         where c.token_hash=$1 and c.credential_version=$2 and c.expires_at>clock_timestamp() and c.completed_at is null and c.attempts<5 for update`,
        [tokenHash, owner.credential_version],
      );
      const challenge = result.rows[0];
      if (!challenge) throw new UnauthorizedException();
      const challengeLifetime = await client.query<{ active: boolean }>(
        "select expires_at>clock_timestamp() as active from admin_auth_challenges where id=$1",
        [challenge.id],
      );
      if (!challengeLifetime.rows[0]?.active) throw new UnauthorizedException();
      if (
        (owner.mfa_state === "active" && challenge.purpose !== "verify") ||
        (owner.mfa_state === "recovery_pending" && challenge.purpose !== "recovery")
      )
        throw new UnauthorizedException();
      const challengeCsrf = oneHeader(request, "x-csrf-token");
      if (
        !challengeCsrf ||
        !/^[A-Za-z0-9_-]{43}$/.test(challengeCsrf) ||
        !timingSafeEqual(
          Buffer.from(challenge.csrf_token_hash),
          Buffer.from(hash(challengeCsrf)),
        )
      )
        throw new ForbiddenException();
      await client.query(
        "update admin_auth_challenges set attempts=attempts+1 where id=$1",
        [challenge.id],
      );
      const used = await client.query(
        "update admin_recovery_codes set used_at=now() where admin_user_id=1 and code_hash=$1 and used_at is null returning id",
        [hash(recoveryCode)],
      );
      if (used.rowCount !== 1) {
        await client.query(
          "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.recovery_code_failed','admin_auth_challenge',$1,'{}'::jsonb)",
          [challenge.id],
        );
        return null;
      }
      await client.query(
        "update admin_auth_challenges set completed_at=now(),pending_totp_secret_encrypted=null where id=$1",
        [challenge.id],
      );
      if (owner.mfa_state === "active") {
        const reset = await client.query<{ credential_version: number }>(
          "update admin_users set mfa_state='recovery_pending',credential_version=credential_version+1,updated_at=now() where id=1 returning credential_version",
        );
        owner.credential_version = reset.rows[0]!.credential_version;
        await client.query(
          "update admin_sessions set revoked_at=clock_timestamp() where admin_user_id=1 and revoked_at is null",
        );
      }
      await client.query(
        "update admin_mfa_recovery_grants set revoked_at=clock_timestamp() where admin_user_id=1 and consumed_at is null and revoked_at is null",
      );
      const recoveryGrantToken = randomBytes(32).toString("base64url");
      const recoveryGrantCsrf = randomBytes(32).toString("base64url");
      const secret = generateTotpSecret();
      await client.query(
        `insert into admin_mfa_recovery_grants (admin_user_id,token_hash,csrf_token_hash,pending_totp_secret_encrypted,credential_version,expires_at)
         values (1,$1,$2,$3,$4,clock_timestamp()+make_interval(secs=>$5))`,
        [
          hash(recoveryGrantToken),
          hash(recoveryGrantCsrf),
          encryptTotpSecret(secret, this.env),
          owner.credential_version,
          RECOVERY_GRANT_SECONDS,
        ],
      );
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.mfa_recovery_started','admin_mfa_recovery_grant',$1,$2::jsonb)",
        [hash(recoveryGrantToken), JSON.stringify({ expiresInSeconds: RECOVERY_GRANT_SECONDS })],
      );
      return {
        recoveryGrantToken,
        recoveryGrantCsrfToken: recoveryGrantCsrf,
        nextStep: "recovery_enroll",
        expiresInSeconds: RECOVERY_GRANT_SECONDS,
      };
    });
    if (!result) throw new UnauthorizedException();
    return result;
  }

  async getRecoveryEnrollment(request: AuthRequest): Promise<Record<string, unknown>> {
    assertAdminOrigin(request, this.env);
    requireTrustedClientId(request, this.env);
    const token = this.recoveryGrantToken(request);
    const csrf = oneHeader(request, "x-csrf-token");
    if (!csrf || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) throw new ForbiddenException();
    const result = await this.db().query<{ pending_totp_secret_encrypted: string; email: string; requires_password_setup: boolean; expires_in_seconds: number }>(
      `select r.pending_totp_secret_encrypted,r.requires_password_setup,u.email,
              ceil(extract(epoch from (r.expires_at-clock_timestamp())))::int as expires_in_seconds
       from admin_mfa_recovery_grants r join admin_users u on u.id=r.admin_user_id
       where r.token_hash=$1 and r.csrf_token_hash=$2 and r.credential_version=u.credential_version
         and u.id=1 and u.disabled_at is null and u.mfa_state='recovery_pending'
         and r.expires_at>clock_timestamp() and r.consumed_at is null and r.revoked_at is null and r.attempts<5`,
      [hash(token), hash(csrf)],
    );
    const grant = result.rows[0];
    if (!grant) throw new UnauthorizedException();
    const secret = decryptTotpSecret(grant.pending_totp_secret_encrypted, this.env);
    return {
      totpSecret: secret,
      provisioningUri: generateTotpUri(secret, grant.email),
      requiresPasswordSetup: grant.requires_password_setup,
      expiresInSeconds: grant.expires_in_seconds,
    };
  }

  async completeRecoveryEnrollment(code: string, password: string | undefined, request: AuthRequest): Promise<Record<string, unknown>> {
    assertAdminOrigin(request, this.env);
    const clientId = requireTrustedClientId(request, this.env);
    if (!/^\d{6}$/.test(code)) throw new UnauthorizedException();
    if (password !== undefined) this.checkPasswordShape(password);
    const token = this.recoveryGrantToken(request);
    const csrf = oneHeader(request, "x-csrf-token");
    if (!csrf || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) throw new ForbiddenException();
    const eligible = await this.db().query<{ id: string; requires_password_setup: boolean }>(
      `select r.id,r.requires_password_setup from admin_mfa_recovery_grants r join admin_users u on u.id=r.admin_user_id
       where r.token_hash=$1 and r.csrf_token_hash=$2 and r.credential_version=u.credential_version
         and u.id=1 and u.disabled_at is null and u.mfa_state='recovery_pending'
         and r.expires_at>clock_timestamp() and r.consumed_at is null and r.revoked_at is null and r.attempts<5`,
      [hash(token), hash(csrf)],
    );
    if (eligible.rowCount !== 1) throw new UnauthorizedException();
    const requiresPasswordSetup = eligible.rows[0]!.requires_password_setup;
    if (requiresPasswordSetup !== (password !== undefined)) throw new UnauthorizedException();
    await Promise.all([
      this.rateLimit(`mfa-client|${clientId}`, 5),
      this.rateLimit("mfa-capacity|1", 60),
    ]);
    const passwordHash = password === undefined ? null : await hashPassword(password);
    const result = await this.transaction(async (client) => {
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at || owner.mfa_state !== "recovery_pending")
        throw new UnauthorizedException();
      const grantResult = await client.query<RecoveryGrantRecord>(
        `select r.id,r.pending_totp_secret_encrypted,r.requires_password_setup,r.csrf_token_hash,r.attempts,r.credential_version,r.admin_user_id
         from admin_mfa_recovery_grants r where r.token_hash=$1 and r.admin_user_id=1 and r.credential_version=$2
          and r.expires_at>clock_timestamp() and r.consumed_at is null and r.revoked_at is null and r.attempts<5 for update`,
        [hash(token), owner.credential_version],
      );
      const grant = grantResult.rows[0];
      if (!grant) throw new UnauthorizedException();
      if (grant.requires_password_setup !== (passwordHash !== null))
        throw new UnauthorizedException();
      const lifetime = await client.query<{ active: boolean }>(
        "select expires_at>clock_timestamp() as active from admin_mfa_recovery_grants where id=$1",
        [grant.id],
      );
      if (!lifetime.rows[0]?.active) throw new UnauthorizedException();
      if (!timingSafeEqual(Buffer.from(grant.csrf_token_hash), Buffer.from(hash(csrf))))
        throw new ForbiddenException();
      await client.query("update admin_mfa_recovery_grants set attempts=attempts+1 where id=$1", [grant.id]);
      const secret = decryptTotpSecret(grant.pending_totp_secret_encrypted, this.env);
      const matchedStep = matchingTotpStep(secret, code);
      if (matchedStep === undefined) {
        await client.query(
          "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.mfa_recovery_enrollment_failed','admin_mfa_recovery_grant',$1,'{}'::jsonb)",
          [grant.id],
        );
        return null;
      }
      await client.query(
        "update admin_users set password_hash=coalesce($3,password_hash),totp_secret_encrypted=$1,totp_enabled_at=clock_timestamp(),totp_last_step=$2,mfa_state='active',updated_at=clock_timestamp() where id=1",
        [grant.pending_totp_secret_encrypted, matchedStep, passwordHash],
      );
      await client.query("update admin_mfa_recovery_grants set consumed_at=clock_timestamp() where id=$1", [grant.id]);
      await client.query(
        "update admin_mfa_recovery_grants set revoked_at=clock_timestamp() where admin_user_id=1 and id<>$1 and consumed_at is null and revoked_at is null",
        [grant.id],
      );
      await client.query("delete from admin_recovery_codes where admin_user_id=1");
      const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () => randomBytes(16).toString("base64url"));
      for (const recoveryCode of recoveryCodes)
        await client.query("insert into admin_recovery_codes (admin_user_id,code_hash) values (1,$1)", [hash(recoveryCode)]);
      const sessionToken = randomBytes(32).toString("base64url");
      const csrfToken = randomBytes(32).toString("base64url");
      const session = await client.query<{ id: string }>(
        `insert into admin_sessions (admin_user_id,token_hash,csrf_token_hash,credential_version,expires_at)
         values (1,$1,$2,$3,clock_timestamp()+make_interval(mins=>$4)) returning id`,
        [hash(sessionToken), hash(csrfToken), owner.credential_version, IDLE_TIMEOUT_MINUTES],
      );
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.mfa_recovery_completed','admin_session',$1,$2::jsonb)",
        [session.rows[0]!.id, JSON.stringify({ recoveryCodeCount: recoveryCodes.length })],
      );
      return { sessionToken, csrfToken, recoveryCodes, idleTimeoutSeconds: IDLE_TIMEOUT_MINUTES * 60 };
    });
    if (!result) throw new UnauthorizedException();
    return result;
  }

  async requestPasswordReset(emailInput: string, request: AuthRequest): Promise<{ accepted: true }> {
    assertAdminOrigin(request, this.env);
    const clientId = requireTrustedClientId(request, this.env);
    await this.rateLimit(`password-reset-request-client|${clientId}`, 5);
    await this.rateLimit("password-reset-request-capacity|1", 60);
    const email = emailInput.trim().toLowerCase();
    try {
      return await this.transaction(async (client) => {
        const result = await client.query<AdminRecord>(
          "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 and email=$1 for update",
          [email],
        );
        const owner = result.rows[0];
        if (owner && !owner.disabled_at && owner.mfa_state === "active" && owner.totp_secret_encrypted && owner.totp_enabled_at) {
          try {
            await this.revokeAccountSecurityChallenges(client, "password_reset");
            await this.insertAccountSecurityChallenge(client, owner, "password_reset", owner.email);
            await client.query(
              "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.password_reset_requested','admin_user','1','{}'::jsonb)",
            );
          } catch {
            // Roll back account-specific writes, then return the same public acknowledgement as for unknown addresses.
            throw new AccountSecurityEmailEnqueueError();
          }
        } else {
          // Keep the unknown-address path free of account-specific response details.
          createHmac("sha256", randomBytes(32)).update(email).digest();
        }
        return { accepted: true as const };
      });
    } catch (error) {
      if (!(error instanceof AccountSecurityEmailEnqueueError)) throw error;
      this.logger.error("Admin account-security email enqueue failed.");
      return { accepted: true };
    }
  }

  async completePasswordReset(
    token: string,
    proofType: "totp" | "recovery_code",
    proof: string,
    password: string,
    request: AuthRequest,
  ): Promise<{ ok: true }> {
    assertAdminOrigin(request, this.env);
    const clientId = requireTrustedClientId(request, this.env);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException();
    this.checkPasswordShape(password);
    await this.rateLimit(`password-reset-proof-client|${clientId}`, 5);
    await this.rateLimit("password-reset-proof-capacity|1", 60);
    const tokenHash = hash(token);
    const completed = await this.transaction(async (client) => {
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at || owner.mfa_state !== "active" || !owner.totp_secret_encrypted || !owner.totp_enabled_at) return false;
      const challengeResult = await client.query<AccountSecurityChallengeRecord>(
        `select id,admin_user_id,token_hash,token_key_id,purpose,target_email,credential_version,attempts
         from admin_account_security_challenges
         where token_hash=$1 and admin_user_id=1 and purpose='password_reset' and target_email=$2
           and credential_version=$3 and expires_at>clock_timestamp() and consumed_at is null and revoked_at is null and attempts<5
         for update`,
        [tokenHash, owner.email, owner.credential_version],
      );
      const challenge = challengeResult.rows[0];
      if (!challenge) return false;
      await client.query("update admin_account_security_challenges set attempts=attempts+1 where id=$1", [challenge.id]);

      let matchedStep: number | undefined;
      let validProof = false;
      if (proofType === "totp" && /^\d{6}$/.test(proof)) {
        const secret = decryptTotpSecret(owner.totp_secret_encrypted, this.env);
        matchedStep = matchingTotpStep(secret, proof);
        validProof = matchedStep !== undefined && (owner.totp_last_step === null || BigInt(owner.totp_last_step) < BigInt(matchedStep));
      } else if (proofType === "recovery_code" && /^[A-Za-z0-9_-]{22}$/.test(proof)) {
        const used = await client.query(
          "update admin_recovery_codes set used_at=clock_timestamp() where admin_user_id=1 and code_hash=$1 and used_at is null returning id",
          [hash(proof)],
        );
        validProof = used.rowCount === 1;
      }
      if (!validProof) {
        await client.query(
          "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.password_reset_failed','admin_account_security_challenge',$1,$2::jsonb)",
          [challenge.id, JSON.stringify({ proofType })],
        );
        return false;
      }

      const passwordHash = await hashPassword(password);
      if (owner.credential_version >= 2_147_483_647) throw new ServiceUnavailableException();
      const consumed = await client.query(
        `update admin_account_security_challenges set consumed_at=clock_timestamp()
         where id=$1 and admin_user_id=1 and purpose='password_reset' and credential_version=$2
           and expires_at>clock_timestamp() and consumed_at is null and revoked_at is null and attempts<=5
         returning id`,
        [challenge.id, owner.credential_version],
      );
      if (consumed.rowCount !== 1) throw new UnauthorizedException();
      if (matchedStep !== undefined) {
        const stepped = await client.query(
          "update admin_users set totp_last_step=$1 where id=1 and (totp_last_step is null or totp_last_step < $1)",
          [matchedStep],
        );
        if (stepped.rowCount !== 1) throw new UnauthorizedException();
      }
      const updated = await client.query(
        "update admin_users set password_hash=$1,credential_version=credential_version+1,updated_at=clock_timestamp() where id=1 and credential_version=$2",
        [passwordHash, owner.credential_version],
      );
      if (updated.rowCount !== 1) throw new UnauthorizedException();
      await this.revokeAccountSecurityChallenges(client);
      await this.revokeAuthenticationChallenges(client);
      await client.query("update admin_mfa_recovery_grants set revoked_at=clock_timestamp() where admin_user_id=1 and consumed_at is null and revoked_at is null");
      await client.query("update admin_sessions set revoked_at=clock_timestamp() where admin_user_id=1 and revoked_at is null");
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.password_reset_completed','admin_user','1',$1::jsonb)",
        [JSON.stringify({ proofType })],
      );
      await this.enqueueSecurityNotification(client, "admin.account_security.password_recovered", owner.email);
      return true;
    });
    if (!completed) throw new UnauthorizedException();
    return { ok: true };
  }

  async changePassword(
    currentPassword: string,
    code: string,
    newPassword: string,
    request: AuthRequest,
  ): Promise<Record<string, unknown>> {
    assertAdminOrigin(request, this.env);
    const credential = await this.authenticate(request, true);
    const clientId = requireTrustedClientId(request, this.env);
    this.checkPasswordShape(newPassword);
    if (!/^\d{6}$/.test(code)) throw new UnauthorizedException();
    await Promise.all([
      this.rateLimit(`password-change-client|${clientId}`, 5),
      this.rateLimit("password-change-capacity|1", 60),
    ]);
    const authorization = oneHeader(request, "authorization");
    const csrf = oneHeader(request, "x-csrf-token");
    if (!authorization || !csrf) throw new UnauthorizedException();
    const sessionHash = hash(authorization.slice(7));
    const result = await this.transaction(async (client) => {
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at || owner.mfa_state !== "active" || !owner.totp_secret_encrypted || !owner.totp_enabled_at) return null;
      const sessionResult = await client.query<{ id: string; csrf_token_hash: string }>(
        `select id,csrf_token_hash from admin_sessions where id=$1 and token_hash=$2 and admin_user_id=1
         and credential_version=$3 and revoked_at is null and expires_at>clock_timestamp() for update`,
        [credential.sessionId, sessionHash, owner.credential_version],
      );
      const session = sessionResult.rows[0];
      if (!session || !timingSafeEqual(Buffer.from(session.csrf_token_hash), Buffer.from(hash(csrf)))) return null;
      if (!(await verifyPassword(currentPassword, owner.password_hash))) {
        await client.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.password_change_failed','admin_user','1','{}'::jsonb)");
        return { invalidProof: true as const };
      }
      const secret = decryptTotpSecret(owner.totp_secret_encrypted, this.env);
      const step = matchingTotpStep(secret, code);
      if (step === undefined || owner.totp_last_step !== null && BigInt(owner.totp_last_step) >= BigInt(step)) {
        await client.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.password_change_failed','admin_user','1','{\"reason\":\"mfa\"}'::jsonb)");
        return { invalidProof: true as const };
      }
      if (owner.credential_version >= 2_147_483_647) throw new ServiceUnavailableException();
      const passwordHash = await hashPassword(newPassword);
      const sessionToken = randomBytes(32).toString("base64url");
      const csrfToken = randomBytes(32).toString("base64url");
      const updated = await client.query(
        "update admin_users set password_hash=$1,totp_last_step=$2,credential_version=credential_version+1,updated_at=clock_timestamp() where id=1 and credential_version=$3 returning credential_version",
        [passwordHash, step, owner.credential_version],
      );
      const version = updated.rows[0]?.credential_version;
      if (!version) return null;
      await this.revokeAccountSecurityChallenges(client);
      await this.revokeAuthenticationChallenges(client);
      await client.query("update admin_mfa_recovery_grants set revoked_at=clock_timestamp() where admin_user_id=1 and consumed_at is null and revoked_at is null");
      await client.query("update admin_sessions set revoked_at=clock_timestamp() where admin_user_id=1 and revoked_at is null");
      const created = await client.query<{ id: string }>(
        `insert into admin_sessions (admin_user_id,token_hash,csrf_token_hash,credential_version,expires_at)
         values (1,$1,$2,$3,clock_timestamp()+make_interval(mins=>$4)) returning id`,
        [hash(sessionToken), hash(csrfToken), version, IDLE_TIMEOUT_MINUTES],
      );
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.password_changed','admin_session',$1,'{}'::jsonb)",
        [created.rows[0]!.id],
      );
      await this.enqueueSecurityNotification(client, "admin.account_security.password_changed", owner.email);
      return { sessionToken, csrfToken, idleTimeoutSeconds: IDLE_TIMEOUT_MINUTES * 60 };
    });
    if (!result) throw new UnauthorizedException();
    if ("invalidProof" in result) throw new ForbiddenException({ code: "CREDENTIAL_PROOF_INVALID", message: "Review your current password and authenticator code and try again." });
    return result;
  }

  async requestEmailChange(
    emailInput: string,
    currentPassword: string,
    code: string,
    request: AuthRequest,
  ): Promise<{ requested: true }> {
    assertAdminOrigin(request, this.env);
    const credential = await this.authenticate(request, true);
    const clientId = requireTrustedClientId(request, this.env);
    const email = emailInput.trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/.test(email) || !/^\d{6}$/.test(code)) throw new UnauthorizedException();
    await Promise.all([
      this.rateLimit(`email-change-client|${clientId}`, 5),
      this.rateLimit("email-change-capacity|1", 60),
    ]);
    const authorization = oneHeader(request, "authorization");
    const csrf = oneHeader(request, "x-csrf-token");
    if (!authorization || !csrf) throw new UnauthorizedException();
    const sessionHash = hash(authorization.slice(7));
    const queued = await this.transaction(async (client) => {
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at || owner.mfa_state !== "active" || !owner.totp_secret_encrypted || !owner.totp_enabled_at) return false;
      const sessionResult = await client.query<{ csrf_token_hash: string }>(
        `select csrf_token_hash from admin_sessions where id=$1 and token_hash=$2 and admin_user_id=1
         and credential_version=$3 and revoked_at is null and expires_at>clock_timestamp() for update`,
        [credential.sessionId, sessionHash, owner.credential_version],
      );
      const session = sessionResult.rows[0];
      if (!session || !timingSafeEqual(Buffer.from(session.csrf_token_hash), Buffer.from(hash(csrf)))) return false;
      if (!(await verifyPassword(currentPassword, owner.password_hash))) {
        await client.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.login_email_change_failed','admin_user','1','{}'::jsonb)");
        return { invalidProof: true as const };
      }
      if (email === owner.email) throw new ConflictException({ code: "LOGIN_EMAIL_UNCHANGED" });
      const conflict = await client.query("select 1 from admin_users where email=$1 and id<>1 limit 1", [email]);
      if (conflict.rowCount) throw new ConflictException({ code: "LOGIN_EMAIL_IN_USE" });
      const secret = decryptTotpSecret(owner.totp_secret_encrypted, this.env);
      const step = matchingTotpStep(secret, code);
      if (step === undefined || owner.totp_last_step !== null && BigInt(owner.totp_last_step) >= BigInt(step)) {
        await client.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.login_email_change_failed','admin_user','1','{\"reason\":\"mfa\"}'::jsonb)");
        return { invalidProof: true as const };
      }
      const stepped = await client.query("update admin_users set totp_last_step=$1 where id=1 and (totp_last_step is null or totp_last_step<$1)", [step]);
      if (stepped.rowCount !== 1) return false;
      await this.revokeAccountSecurityChallenges(client, "email_verification");
      await this.insertAccountSecurityChallenge(client, owner, "email_verification", email);
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.login_email_change_requested','admin_user','1',$1::jsonb)",
        [JSON.stringify({ targetEmailHash: hash(email) })],
      );
      return true;
    });
    if (queued && typeof queued === "object" && "invalidProof" in queued)
      throw new ForbiddenException({ code: "CREDENTIAL_PROOF_INVALID", message: "Review your current password and authenticator code and try again." });
    if (!queued) throw new UnauthorizedException();
    return { requested: true };
  }

  async verifyEmailChange(token: string, request: AuthRequest): Promise<{ ok: true }> {
    assertAdminOrigin(request, this.env);
    const clientId = requireTrustedClientId(request, this.env);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException();
    await this.rateLimit(`email-verification-client|${clientId}`, 5);
    await this.rateLimit("email-verification-capacity|1", 60);
    const tokenHash = hash(token);
    const verified = await this.transaction(async (client) => {
      await client.query("select pg_advisory_xact_lock(477,1)");
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at || owner.mfa_state !== "active") return false;
      const result = await client.query<AccountSecurityChallengeRecord>(
        `select id,admin_user_id,token_hash,token_key_id,purpose,target_email,credential_version,attempts
         from admin_account_security_challenges where token_hash=$1 and admin_user_id=1 and purpose='email_verification'
           and credential_version=$2 and expires_at>clock_timestamp() and consumed_at is null and revoked_at is null and attempts<5
         for update`,
        [tokenHash, owner.credential_version],
      );
      const challenge = result.rows[0];
      if (!challenge || challenge.target_email === owner.email) return false;
      await client.query("update admin_account_security_challenges set attempts=attempts+1 where id=$1", [challenge.id]);
      const conflict = await client.query("select 1 from admin_users where email=$1 and id<>1 limit 1", [challenge.target_email]);
      if (conflict.rowCount) {
        await client.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.login_email_change_failed','admin_account_security_challenge',$1,'{\"reason\":\"address_unavailable\"}'::jsonb)", [challenge.id]);
        return false;
      }
      if (owner.credential_version >= 2_147_483_647) throw new ServiceUnavailableException();
      const consumed = await client.query(
        `update admin_account_security_challenges set consumed_at=clock_timestamp()
         where id=$1 and admin_user_id=1 and purpose='email_verification' and credential_version=$2
           and expires_at>clock_timestamp() and consumed_at is null and revoked_at is null and attempts<=5
         returning id`,
        [challenge.id, owner.credential_version],
      );
      if (consumed.rowCount !== 1) throw new UnauthorizedException();
      await this.revokeAccountSecurityChallenges(client);
      await this.revokeAuthenticationChallenges(client);
      await client.query("update admin_mfa_recovery_grants set revoked_at=clock_timestamp() where admin_user_id=1 and consumed_at is null and revoked_at is null");
      await client.query("update admin_sessions set revoked_at=clock_timestamp() where admin_user_id=1 and revoked_at is null");
      let updated;
      try {
        updated = await client.query(
          "update admin_users set email=$1,credential_version=credential_version+1,updated_at=clock_timestamp() where id=1 and credential_version=$2",
          [challenge.target_email, owner.credential_version],
        );
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "23505")
          throw new ConflictException({ code: "LOGIN_EMAIL_IN_USE" });
        throw error;
      }
      if (updated.rowCount !== 1) throw new UnauthorizedException();
      await client.query(
        `update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp()
         where event_type='admin_order.paid' and recipient=$1 and status in ('pending','processing','failed')`,
        [owner.email],
      );
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.login_email_changed','admin_user','1',$1::jsonb)",
        [JSON.stringify({ previousEmailHash: hash(owner.email), newEmailHash: hash(challenge.target_email) })],
      );
      await this.enqueueSecurityNotification(client, "admin.account_security.email_changed", owner.email);
      return true;
    });
    if (!verified) throw new UnauthorizedException();
    return { ok: true };
  }

  /** Builds an account-security email only for an active challenge. The raw link token is derived in memory and is never stored in the outbox. */
  async resolveAccountSecurityEmail(challengeId: string): Promise<{ recipient: string; subject: string; html: string } | null> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challengeId)) return null;
    const result = await this.db().query<AccountSecurityChallengeRecord & { owner_email: string }>(
      `select c.id,c.admin_user_id,c.token_hash,c.token_key_id,c.purpose,c.target_email,c.credential_version,c.attempts,u.email as owner_email
       from admin_account_security_challenges c join admin_users u on u.id=c.admin_user_id
       where c.id=$1 and c.credential_version=u.credential_version and u.id=1 and u.disabled_at is null and u.mfa_state='active'
         and c.expires_at>clock_timestamp() and c.consumed_at is null and c.revoked_at is null and c.attempts<5
         and (c.purpose='email_verification' or c.target_email=u.email)`,
      [challengeId],
    );
    const challenge = result.rows[0];
    if (!challenge) return null;
    const keyring = parseTotpEncryptionKeyring(this.env.ADMIN_AUTH_ENCRYPTION_KEYS, this.env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID);
    const key = keyring?.keys.get(challenge.token_key_id);
    if (!key) throw new ServiceUnavailableException();
    const token = this.accountSecurityToken(key, challenge.id, challenge.admin_user_id, challenge.purpose, challenge.credential_version);
    const configuredOrigin = this.env.ADMIN_AUTH_ORIGIN;
    let origin: string;
    try {
      const parsed = new URL(configuredOrigin ?? "");
      if (parsed.origin !== configuredOrigin || parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password || this.env.NODE_ENV === "production" && parsed.protocol !== "https:") throw new Error();
      origin = parsed.origin;
    } catch { throw new ServiceUnavailableException(); }
    const reset = challenge.purpose === "password_reset";
    const link = `${origin}/${reset ? "reset-password" : "verify-email"}#token=${token}`;
    const subject = reset ? "Reset your Auray Admin password" : "Verify your Auray Admin login email";
    const intro = reset
      ? "A password reset was requested for your Auray Admin account. The link expires in 15 minutes. You will still need your authenticator or an unused recovery code to set a new password."
      : "A request was made to change the login email for your Auray Admin account. The link expires in 30 minutes. Your login email will not change until this verification is completed.";
    return {
      recipient: challenge.target_email,
      subject,
      html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(link)}">${reset ? "Continue password reset" : "Verify new login email"}</a></p><p>If you did not request this, ignore this email. No password or authenticator details are included.</p>`,
    };
  }

  private accountSecurityToken(key: Buffer, id: string, ownerId: number, purpose: AccountSecurityChallengePurpose, credentialVersion: number): string {
    return createHmac("sha256", key)
      .update(`auray-admin-account-security-v1\0${ownerId}\0${purpose}\0${credentialVersion}\0${id}`)
      .digest("base64url");
  }

  private async insertAccountSecurityChallenge(
    client: PoolClient,
    owner: AdminRecord,
    purpose: AccountSecurityChallengePurpose,
    targetEmail: string,
  ): Promise<string> {
    const keyring = parseTotpEncryptionKeyring(this.env.ADMIN_AUTH_ENCRYPTION_KEYS, this.env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID);
    if (!keyring) throw new ServiceUnavailableException();
    const key = keyring.keys.get(keyring.activeKeyId);
    if (!key) throw new ServiceUnavailableException();
    const id = randomUUID();
    const token = this.accountSecurityToken(key, id, owner.id, purpose, owner.credential_version);
    const seconds = purpose === "password_reset" ? PASSWORD_RESET_SECONDS : EMAIL_VERIFICATION_SECONDS;
    await client.query(
      `insert into admin_account_security_challenges (id,admin_user_id,token_hash,token_key_id,purpose,target_email,credential_version,expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+make_interval(secs=>$8))`,
      [id, owner.id, hash(token), keyring.activeKeyId, purpose, targetEmail, owner.credential_version, seconds],
    );
    const eventType = purpose === "password_reset"
      ? "admin.account_security.password_reset_requested"
      : "admin.account_security.email_verification_requested";
    await client.query(
      `insert into email_outbox (idempotency_key,event_type,recipient,payload,status,available_at,delivery_status)
       values ($1,$2,$3,$4::jsonb,'pending',clock_timestamp(),'queued')`,
      [`admin-account-security:${purpose}:${id}`, eventType, targetEmail, JSON.stringify({ challengeId: id })],
    );
    return id;
  }

  private async enqueueSecurityNotification(client: PoolClient, eventType: string, recipient: string): Promise<void> {
    await client.query(
      `insert into email_outbox (idempotency_key,event_type,recipient,payload,status,available_at,delivery_status)
       values ($1,$2,$3,'{}'::jsonb,'pending',clock_timestamp(),'queued')`,
      [`admin-security:${randomUUID()}`, eventType, recipient],
    );
  }

  private async revokeAccountSecurityChallenges(client: PoolClient, purpose?: AccountSecurityChallengePurpose): Promise<void> {
    await client.query(
      `update email_outbox set status='cancelled',claimed_until=null,updated_at=clock_timestamp()
       where status in ('pending','processing') and event_type in ('admin.account_security.password_reset_requested','admin.account_security.email_verification_requested')
         and payload->>'challengeId' in (select id::text from admin_account_security_challenges
           where admin_user_id=1 and consumed_at is null and revoked_at is null and ($1::text is null or purpose=$1))`,
      [purpose ?? null],
    );
    await client.query(
      `update admin_account_security_challenges set revoked_at=clock_timestamp()
       where admin_user_id=1 and consumed_at is null and revoked_at is null and ($1::text is null or purpose=$1)`,
      [purpose ?? null],
    );
  }

  private async revokeAuthenticationChallenges(client: PoolClient): Promise<void> {
    await client.query("update admin_auth_challenges set completed_at=clock_timestamp(),pending_totp_secret_encrypted=null where completed_at is null");
  }

  private recoveryGrantToken(request: AuthRequest): string {
    const authorization = oneHeader(request, "authorization");
    const match = authorization ? /^Recovery ([A-Za-z0-9_-]{43})$/.exec(authorization) : null;
    if (!match) throw new UnauthorizedException();
    return match[1]!;
  }

  async authenticate(
    request: AuthRequest,
    requireCsrf = request.method !== "GET" && request.method !== "HEAD",
  ): Promise<AdminCredential> {
    const authorization = oneHeader(request, "authorization");
    if (!authorization || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization))
      throw new UnauthorizedException();
    if (requireCsrf) assertAdminOrigin(request, this.env);
    const token = authorization.slice(7);
    const tokenHash = hash(token);
    const clientCsrf = oneHeader(request, "x-csrf-token");
    if (requireCsrf && (!clientCsrf || !/^[A-Za-z0-9_-]{43}$/.test(clientCsrf)))
      throw new ForbiddenException();
    const csrfHash = requireCsrf ? hash(clientCsrf!) : null;
    const current = await this.db().query<{ csrf_token_hash: string }>(
      `select s.csrf_token_hash from admin_sessions s join admin_users u on u.id=s.admin_user_id
       where s.token_hash=$1 and s.credential_version=u.credential_version and u.id=1 and u.disabled_at is null and u.mfa_state='active' and s.revoked_at is null and s.expires_at>clock_timestamp()`,
      [tokenHash],
    );
    const storedCsrf = current.rows[0]?.csrf_token_hash;
    if (!storedCsrf) throw new UnauthorizedException();
    if (
      requireCsrf &&
      !timingSafeEqual(Buffer.from(storedCsrf), Buffer.from(csrfHash!))
    )
      throw new ForbiddenException();
    const found = await this.db().query<{
      id: string;
      admin_user_id: number;
      email: string;
      csrf_token_hash: string;
    }>(
      `update admin_sessions s set last_activity_at=clock_timestamp(),expires_at=clock_timestamp()+make_interval(mins=>$2)
       from admin_users u where s.token_hash=$1 and s.admin_user_id=u.id and s.credential_version=u.credential_version and u.id=1 and u.disabled_at is null and u.mfa_state='active' and s.revoked_at is null and s.expires_at>clock_timestamp() and ($3::text is null or s.csrf_token_hash=$3)
       returning s.id,u.id as admin_user_id,u.email,s.csrf_token_hash`,
      [tokenHash, IDLE_TIMEOUT_MINUTES, csrfHash],
    );
    const session = found.rows[0];
    if (!session) throw new UnauthorizedException();
    return {
      adminId: session.admin_user_id,
      email: session.email,
      sessionId: session.id,
      csrfTokenHash: session.csrf_token_hash,
    };
  }

  /** Rechecks the owner password and consumes a fresh, non-replayed TOTP step for sensitive external integrations. */
  async verifyFreshOwner(password: string, code: string, request: AuthRequest): Promise<boolean> {
    await this.authenticate(request, true);
    if (typeof password !== "string" || password.length < 8 || password.length > 256 || !/^\d{6}$/.test(code)) return false;
    return this.transaction(async (client) => {
      const result = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = result.rows[0];
      if (!owner || owner.disabled_at || owner.mfa_state !== "active" || !owner.totp_secret_encrypted || !owner.totp_enabled_at) return false;
      const passwordValid = await verifyPassword(password, owner.password_hash);
      const step = passwordValid ? matchingTotpStep(decryptTotpSecret(owner.totp_secret_encrypted, this.env), code) : undefined;
      if (step === undefined || owner.totp_last_step !== null && BigInt(owner.totp_last_step) >= BigInt(step)) {
        await client.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.fresh_verification_failed','admin_user','1','{}'::jsonb)");
        return false;
      }
      const consumed = await client.query(
        "update admin_users set totp_last_step=$1 where id=1 and (totp_last_step is null or totp_last_step<$1)",
        [step],
      );
      if (consumed.rowCount !== 1) return false;
      await client.query("insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.fresh_verification_succeeded','admin_user','1','{}'::jsonb)");
      return true;
    });
  }

  async logout(request: AuthRequest): Promise<{ ok: true }> {
    assertAdminOrigin(request, this.env);
    const authorization = oneHeader(request, "authorization");
    const csrf = oneHeader(request, "x-csrf-token");
    if (!authorization || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization))
      throw new UnauthorizedException();
    if (!csrf || !/^[A-Za-z0-9_-]{43}$/.test(csrf))
      throw new ForbiddenException();
    const tokenHash = hash(authorization.slice(7));
    return this.transaction(async (client) => {
      const ownerResult = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at,mfa_state from admin_users where id=1 for update",
      );
      const owner = ownerResult.rows[0];
      if (!owner || owner.disabled_at || owner.mfa_state !== "active")
        throw new UnauthorizedException();
      const sessionResult = await client.query<{ id: string; csrf_token_hash: string }>(
        `select id,csrf_token_hash from admin_sessions where token_hash=$1 and admin_user_id=1
         and credential_version=$2 and revoked_at is null and expires_at>clock_timestamp() for update`,
        [tokenHash, owner.credential_version],
      );
      const session = sessionResult.rows[0];
      if (!session) throw new UnauthorizedException();
      if (!timingSafeEqual(Buffer.from(session.csrf_token_hash), Buffer.from(hash(csrf))))
        throw new ForbiddenException();
      const revoked = await client.query(
        "update admin_sessions set revoked_at=clock_timestamp() where id=$1 and revoked_at is null",
        [session.id],
      );
      if (revoked.rowCount !== 1) throw new UnauthorizedException();
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.logout','admin_session',$1,'{}'::jsonb)",
        [session.id],
      );
      return { ok: true };
    });
  }

  async rotateRecoveryCodes(
    request: AuthRequest,
    code: string,
  ): Promise<{ recoveryCodes: string[] }> {
    const credential = await this.authenticate(request, true);
    await this.rateLimit("mfa-account|1");
    if (!/^\d{6}$/.test(code)) throw new UnauthorizedException();
    return this.transaction(async (client) => {
      const lockedOwner = await client.query<{ credential_version: number }>(
        "select credential_version from admin_users where id=1 and disabled_at is null for update",
      );
      if (!lockedOwner.rows[0]) throw new UnauthorizedException();
      const stillActive = await client.query<{ id: string }>(
        `select s.id from admin_sessions s where s.id=$1 and s.admin_user_id=1 and s.credential_version=$2 and s.csrf_token_hash=$3 and s.revoked_at is null and s.expires_at>clock_timestamp() for update`,
        [
          credential.sessionId,
          lockedOwner.rows[0].credential_version,
          credential.csrfTokenHash,
        ],
      );
      if (stillActive.rowCount !== 1) throw new UnauthorizedException();
      const result = await client.query<AdminRecord>(
        "select id,email,password_hash,totp_secret_encrypted,totp_enabled_at,totp_last_step,credential_version,disabled_at from admin_users where id=1 and disabled_at is null for update",
      );
      const owner = result.rows[0];
      const secret = owner?.totp_secret_encrypted
        ? decryptTotpSecret(owner.totp_secret_encrypted, this.env)
        : undefined;
      const step = secret ? matchingTotpStep(secret, code) : undefined;
      if (
        !owner ||
        !secret ||
        step === undefined ||
        owner.totp_enabled_at === null ||
        (owner.totp_last_step !== null &&
          BigInt(owner.totp_last_step) >= BigInt(step))
      )
        throw new UnauthorizedException();
      const updated = await client.query(
        "update admin_users set totp_last_step=$1 where id=1 and (totp_last_step is null or totp_last_step < $1)",
        [step],
      );
      if (updated.rowCount !== 1) throw new UnauthorizedException();
      await client.query(
        "delete from admin_recovery_codes where admin_user_id=1",
      );
      const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
        randomBytes(16).toString("base64url"),
      );
      for (const recoveryCode of recoveryCodes)
        await client.query(
          "insert into admin_recovery_codes (admin_user_id,code_hash) values (1,$1)",
          [hash(recoveryCode)],
        );
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.recovery_codes_rotated','admin_user','1','{}'::jsonb)",
      );
      return { recoveryCodes };
    });
  }

  async reencryptTotpSeeds(): Promise<{ ownerSeedRotated: boolean }> {
    return this.transaction(async (client) => {
      const ownerResult = await client.query<{
        totp_secret_encrypted: string | null;
      }>("select totp_secret_encrypted from admin_users where id=1 for update");
      if (!ownerResult.rows[0]) throw new ServiceUnavailableException();
      const oldCiphertext = ownerResult.rows[0].totp_secret_encrypted;
      if (oldCiphertext) {
        const nextCiphertext = encryptTotpSecret(
          decryptTotpSecret(oldCiphertext, this.env),
          this.env,
        );
        await client.query(
          "update admin_users set totp_secret_encrypted=$1,updated_at=now() where id=1",
          [nextCiphertext],
        );
      }
      const grants = await client.query<{ id: string; pending_totp_secret_encrypted: string }>(
        "select id,pending_totp_secret_encrypted from admin_mfa_recovery_grants where consumed_at is null and revoked_at is null for update",
      );
      for (const grant of grants.rows) {
        const nextCiphertext = encryptTotpSecret(
          decryptTotpSecret(grant.pending_totp_secret_encrypted, this.env),
          this.env,
        );
        await client.query(
          "update admin_mfa_recovery_grants set pending_totp_secret_encrypted=$1 where id=$2",
          [nextCiphertext, grant.id],
        );
      }
      // Login challenges are short-lived. Revoke them; recovery grants are durable and re-encrypted in place.
      await client.query("delete from admin_auth_challenges");
      await this.revokeAccountSecurityChallenges(client);
      await client.query(
        "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (1,'admin.totp_encryption_key_rotated','admin_user','1',$1::jsonb)",
        [
          JSON.stringify({
            ownerSeedRotated: Boolean(oldCiphertext),
            activeRecoveryGrantsRotated: grants.rowCount ?? 0,
            pendingChallengesRevoked: true,
          }),
        ],
      );
      return { ownerSeedRotated: Boolean(oldCiphertext) };
    });
  }

  async authorize(request: unknown): Promise<CatalogueOwnerPrincipal | null> {
    if (typeof request !== "object" || request === null) return null;
    try {
      const credential = await this.authenticate(request as AuthRequest);
      return { ownerId: credential.adminId };
    } catch {
      return null;
    }
  }

  private async checkChallenge(
    tokenHash: string,
    request: AuthRequest,
    purpose?: "verify",
  ): Promise<void> {
    const result = await this.db().query<ChallengeRecord>(
      `select c.id,c.purpose,c.pending_totp_secret_encrypted,c.attempts,c.completed_at,c.csrf_token_hash,c.credential_version,u.id as admin_user_id
       from admin_auth_challenges c cross join admin_users u
       where c.token_hash=$1 and c.credential_version=u.credential_version and u.id=1 and u.disabled_at is null and c.expires_at>clock_timestamp() and c.completed_at is null and c.attempts<5 and ($2::text is null or c.purpose=$2)`,
      [tokenHash, purpose ?? null],
    );
    const challenge = result.rows[0];
    if (!challenge) throw new UnauthorizedException();
    const csrf = oneHeader(request, "x-csrf-token");
    if (
      !csrf ||
      !/^[A-Za-z0-9_-]{43}$/.test(csrf) ||
      !timingSafeEqual(
        Buffer.from(challenge.csrf_token_hash),
        Buffer.from(hash(csrf)),
      )
    )
      throw new ForbiddenException();
  }

  private async audit(
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>,
    actorAdminId: number | null = 1,
  ): Promise<void> {
    await this.db().query(
      "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values ($1,$2,$3,$4,$5::jsonb)",
      [actorAdminId, action, entityType, entityId, JSON.stringify(details)],
    );
  }
}

export async function hashInitialPassword(password: string): Promise<string> {
  if (password.length < 8 || password.length > 256)
    throw new Error("Password must contain between 8 and 256 characters.");
  return hashPassword(password);
}
