export interface RuntimeConfig {
  port: number;
  databaseUrl?: string;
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
  if (databaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new Error("DATABASE_URL must use the PostgreSQL protocol.");
    }
    if (!parsed.hostname || parsed.pathname.length < 2) {
      throw new Error("DATABASE_URL must include a PostgreSQL host and database name.");
    }
  }
  return databaseUrl ? { port, databaseUrl } : { port };
}
