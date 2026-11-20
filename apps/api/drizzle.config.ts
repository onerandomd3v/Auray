import { defineConfig } from "drizzle-kit";
import { loadApiLocalEnv } from "./src/config/local-env.js";

loadApiLocalEnv();

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be set in the environment or apps/api/.env.local.");
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/database/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL },
  strict: true,
  verbose: true,
});
