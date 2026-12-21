import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { databaseTarget } from "./e2e/support/env.mjs";

// Even a direct Vitest invocation must never fall back to development.
process.env.DATABASE_URL = databaseTarget("test").url;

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
