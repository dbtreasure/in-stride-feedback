import { defineConfig, devices } from "@playwright/test";
import {
  E2E_ACCESS_CODE,
  E2E_BASE_URL,
  E2E_PORT,
  e2eDatabaseUrl,
  maintenanceDatabaseUrl,
} from "./e2e/support/env.mjs";

/**
 * Automated browser checks: `npm run test:e2e`.
 *
 * Every run rebuilds a dedicated database, builds the app and starts it on its
 * own port, so runs are repeatable and never see development data. No external
 * service is called: OPENAI_API_KEY is blanked for the server under test.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  reporter: [["list"]],
  outputDir: "./e2e/.results",
  use: {
    baseURL: E2E_BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node scripts/prepare-db.mjs && next build && next start -p ${E2E_PORT}`,
    url: E2E_BASE_URL,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      DATABASE_URL: e2eDatabaseUrl(),
      E2E_DEVELOPMENT_DATABASE_URL: maintenanceDatabaseUrl(),
      DEMO_ACCESS_CODE: E2E_ACCESS_CODE,
      OPENAI_API_KEY: "",
      // Controllable stand-ins for outside providers; refused on deployments.
      PROVIDER_MODE: "fake",
      NEXT_PUBLIC_POSTHOG_KEY: "",
      // The seeded attorney gets the placeholder address, never a real inbox.
      TEST_INBOX_EMAIL: "",
    },
  },
});
