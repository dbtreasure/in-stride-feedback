import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { localDatabaseUrl } from "./e2e/support/env.mjs";

// Tests that talk to the real local Postgres. Run with `npm run test:db`.
if (!process.env.DATABASE_URL && existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

// TEST_DATABASE_NAME points the tests at a throwaway database on the same
// local server (prepare it with `npm run db:test:prepare`).
if (process.env.TEST_DATABASE_NAME) {
  if (!/^[a-z0-9_]+_test$/.test(process.env.TEST_DATABASE_NAME)) {
    throw new Error("TEST_DATABASE_NAME must end in _test.");
  }
  process.env.DATABASE_URL = localDatabaseUrl(process.env.TEST_DATABASE_NAME);
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["lib/**/*.db.test.ts"],
    fileParallelism: false,
  },
});
