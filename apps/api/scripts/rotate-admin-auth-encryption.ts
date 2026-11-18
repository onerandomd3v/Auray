import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { Pool } from "pg";
import { AdminAuthService } from "../src/admin-auth/admin-auth.service.js";
import { parseTotpEncryptionKeyring } from "../src/admin-auth/totp-keyring.js";

loadEnv({ path: resolve("../../.env.local") });

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (
    !databaseUrl ||
    !parseTotpEncryptionKeyring(
      process.env.ADMIN_AUTH_ENCRYPTION_KEYS,
      process.env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
    )
  )
    throw new Error(
      "DATABASE_URL, a valid ADMIN_AUTH_ENCRYPTION_KEYS keyring, and ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID are required.",
    );
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const result = await new AdminAuthService(
      pool,
      process.env,
    ).reencryptTotpSeeds();
    process.stdout.write(
      `TOTP seed encryption updated; owner seed rotated: ${result.ownerSeedRotated}. Outstanding MFA challenges were revoked.\n`,
    );
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Admin authentication key rotation failed."}\n`,
  );
  process.exitCode = 1;
});
