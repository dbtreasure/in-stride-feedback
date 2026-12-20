import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["lib/**/*.test.ts"],
    // Database tests need a running Postgres: `npm run test:db`.
    // Live checks call real providers and are opt-in: `npm run test:live`.
    exclude: ["lib/**/*.db.test.ts", "lib/**/*.live.test.ts"],
  },
});
