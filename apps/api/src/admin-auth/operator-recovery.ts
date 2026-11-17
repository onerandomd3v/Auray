import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { encryptTotpSecret, generateTotpSecret, hashAdminCredential, hashInitialPassword } from "./admin-auth.service.js";
import { parseTotpEncryptionKeyring } from "./totp-keyring.js";

export interface OperatorRecoveryCredentials {
  recoveryGrantToken: string;
  recoveryGrantCsrf: string;
}

export async function performOperatorRecovery(
  pool: Pool,
  env: NodeJS.ProcessEnv,
): Promise<OperatorRecoveryCredentials> {
  const verificationId = env.ADMIN_OPERATOR_VERIFICATION_ID?.trim();
  const operatorId = env.ADMIN_OPERATOR_ID?.trim();
  if (
    !verificationId ||
    !operatorId ||
    !parseTotpEncryptionKeyring(
      env.ADMIN_AUTH_ENCRYPTION_KEYS,
      env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
    )
  )
    throw new Error("Valid TOTP encryption key configuration, ADMIN_OPERATOR_ID and ADMIN_OPERATOR_VERIFICATION_ID are required.");
  if (!/^[A-Za-z0-9._:-]{8,120}$/.test(verificationId))
    throw new Error("ADMIN_OPERATOR_VERIFICATION_ID must reference the completed identity-verification record.");
  if (!/^[A-Za-z0-9._:@-]{3,120}$/.test(operatorId))
    throw new Error("ADMIN_OPERATOR_ID must be a stable operator identifier.");

  const unrecoverablePassword = randomBytes(32).toString("base64url");
  const passwordHash = await hashInitialPassword(unrecoverablePassword);
  const recoveryGrantToken = randomBytes(32).toString("base64url");
  const recoveryGrantCsrf = randomBytes(32).toString("base64url");
  const pendingSecret = generateTotpSecret();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const owner = await client.query("select id from admin_users where id=1 for update");
    if (owner.rowCount !== 1)
      throw new Error("The single-owner admin must be bootstrapped before recovery.");
    await client.query(
      "update admin_users set password_hash=$1,totp_secret_encrypted=null,totp_enabled_at=null,totp_last_step=null,mfa_state='recovery_pending',credential_version=credential_version+1,updated_at=now() where id=1",
      [passwordHash],
    );
    await client.query("delete from admin_recovery_codes where admin_user_id=1");
    await client.query("delete from admin_auth_challenges");
    await client.query("delete from admin_mfa_recovery_grants where admin_user_id=1");
    await client.query("update admin_sessions set revoked_at=now() where admin_user_id=1 and revoked_at is null");
    const credentialVersion = await client.query<{ credential_version: number }>(
      "select credential_version from admin_users where id=1",
    );
    await client.query(
      `insert into admin_mfa_recovery_grants (admin_user_id,token_hash,csrf_token_hash,pending_totp_secret_encrypted,requires_password_setup,credential_version,expires_at)
       values (1,$1,$2,$3,true,$4,clock_timestamp()+interval '15 minutes')`,
      [
        hashAdminCredential(recoveryGrantToken),
        hashAdminCredential(recoveryGrantCsrf),
        encryptTotpSecret(pendingSecret, env),
        credentialVersion.rows[0]!.credential_version,
      ],
    );
    await client.query(
      "insert into audit_events (actor_admin_id,action,entity_type,entity_id,details) values (null,'admin.operator_recovery','admin_user','1',$1::jsonb)",
      [JSON.stringify({ operatorId, verificationId, recoveryGrantHash: hashAdminCredential(recoveryGrantToken) })],
    );
    await client.query("commit");
    return { recoveryGrantToken, recoveryGrantCsrf };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
