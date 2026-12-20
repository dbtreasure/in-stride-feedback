import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Opt-in live checks: they call the real providers with the keys in
// .env.local. Run with `npm run test:live`; nothing else runs them.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["lib/**/*.live.test.ts"],
    fileParallelism: false,
    testTimeout: 180_000,
  },
});
