import { defineConfig, devices } from "@playwright/test";
import {
  E2E_ACCESS_CODE,
  E2E_BASE_URL,
  E2E_INBOUND_ADDRESS,
  E2E_PORT,
  E2E_TEST_INBOX,
  E2E_WEBHOOK_SECRET,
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
      // Seed recording IDs through the reports API. A fake project makes the
      // replay URL available while the empty SDK key keeps analytics offline.
      NEXT_PUBLIC_POSTHOG_KEY: "",
      NEXT_PUBLIC_POSTHOG_PROJECT_ID: "phc_e2e",
      NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
      NEXT_PUBLIC_POSTHOG_SESSION_REPLAY: "false",
      // Reserved addresses that cannot receive mail, never a real inbox. The
      // email provider is the fake: nothing is sent to either.
      TEST_INBOX_EMAIL: E2E_TEST_INBOX,
      INBOUND_EMAIL_ADDRESS: E2E_INBOUND_ADDRESS,
      RESEND_API_KEY: "",
      // Linear is the fake: blanked so no key in .env.local can ever be used.
      LINEAR_API_KEY: "",
      LINEAR_TEAM_ID: "",
      LINEAR_PROJECT_ID: "",
      // A fixed test value, not a secret: the checks sign their own webhooks.
      RESEND_WEBHOOK_SECRET: E2E_WEBHOOK_SECRET,
    },
  },
});
