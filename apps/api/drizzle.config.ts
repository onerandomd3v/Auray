import { defineConfig } from "drizzle-kit";
import { loadApiLocalEnv } from "./src/config/local-env.js";
import { databaseMigrationUrl } from "./src/config/database-migration-url.js";

loadApiLocalEnv();

const migrationUrl = databaseMigrationUrl(process.env);
if (!migrationUrl) {
  throw new Error("DATABASE_MIGRATION_URL or DATABASE_URL must be set in the environment or apps/api/.env.local.");
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/database/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: migrationUrl },
  strict: true,
  verbose: true,
});
