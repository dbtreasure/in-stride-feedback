import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

// drizzle-kit runs outside Next.js, so load the local env file ourselves.
if (!process.env.DATABASE_URL && existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/db/schema.ts",
  out: "./drizzle",
  // Only `migrate` needs a database; `generate` works from the schema alone.
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  strict: true,
});
