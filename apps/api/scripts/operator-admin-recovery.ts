import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { Pool } from "pg";
import { performOperatorRecovery } from "../src/admin-auth/operator-recovery.js";
import { parseTotpEncryptionKeyring } from "../src/admin-auth/totp-keyring.js";

loadEnv({ path: resolve("../../.env.local") });

async function main(): Promise<void> {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true)
    throw new Error("Operator recovery requires an interactive controlled terminal; refusing to expose one-time credentials to piped output.");
  const databaseUrl = process.env.DATABASE_URL;
  if (
    !databaseUrl ||
    !parseTotpEncryptionKeyring(
      process.env.ADMIN_AUTH_ENCRYPTION_KEYS,
      process.env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
    )
  )
    throw new Error(
      "DATABASE_URL and valid TOTP encryption key configuration are required.",
    );
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  let credentials: Awaited<ReturnType<typeof performOperatorRecovery>>;
  try {
    credentials = await performOperatorRecovery(pool, process.env);
  } finally {
    await pool.end();
  }
  process.stdout.write(
    `Owner recovery entered a restricted password-and-TOTP setup state. A disabled owner remains disabled. Deliver this one-time grant and CSRF proof to the verified owner through the approved secure channel; do not redirect or log this output.\nRecovery grant: ${credentials.recoveryGrantToken}\nRecovery CSRF: ${credentials.recoveryGrantCsrf}\n`,
  );
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Operator recovery failed."}\n`,
  );
  process.exitCode = 1;
});
