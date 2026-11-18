import { parseTotpEncryptionKeyring } from "./admin-auth/totp-keyring.js";

export interface RuntimeConfig {
  port: number;
  databaseUrl?: string;
}

function validKeyring(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const entries = Object.entries(
      JSON.parse(value) as Record<string, unknown>,
    );
    return (
      entries.length >= 1 &&
      entries.length <= 2 &&
      entries.every(([id, secret]) => {
        if (
          !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(id) ||
          typeof secret !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(secret)
        )
          return false;
        const decoded = Buffer.from(secret, "base64url");
        return (
          decoded.length === 32 && decoded.toString("base64url") === secret
        );
      })
    );
  } catch {
    return false;
  }
}

function validAdminOrigin(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.origin === value && parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateEnvironment(env: NodeJS.ProcessEnv): RuntimeConfig {
  const rawPort = env.PORT ?? "4000";
  if (!/^[0-9]+$/.test(rawPort)) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (env.NODE_ENV === "production" && !databaseUrl) {
    throw new Error("DATABASE_URL is required in production.");
  }
  if (env.NODE_ENV === "production") {
    if (!validKeyring(env.ADMIN_BFF_KEYS))
      throw new Error(
        "ADMIN_BFF_KEYS must contain one current and at most one previous 32-byte base64url key.",
      );
    if (
      !parseTotpEncryptionKeyring(
        env.ADMIN_AUTH_ENCRYPTION_KEYS,
        env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
      )
    )
      throw new Error(
        "ADMIN_AUTH_ENCRYPTION_KEYS and ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID must identify one current and at most one previous 32-byte base64url key.",
      );
    if (!validAdminOrigin(env.ADMIN_AUTH_ORIGIN))
      throw new Error(
        "ADMIN_AUTH_ORIGIN must be the exact HTTPS admin origin.",
      );
  }
  if (databaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error(
        "DATABASE_URL must be a valid PostgreSQL connection URL.",
      );
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new Error("DATABASE_URL must use the PostgreSQL protocol.");
    }
    if (!parsed.hostname || parsed.pathname.length < 2) {
      throw new Error(
        "DATABASE_URL must include a PostgreSQL host and database name.",
      );
    }
  }
  return databaseUrl ? { port, databaseUrl } : { port };
}
