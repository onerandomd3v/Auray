export function databaseMigrationUrl(env: NodeJS.ProcessEnv): string | undefined {
  return env.DATABASE_MIGRATION_URL?.trim() || env.DATABASE_URL?.trim() || undefined;
}
