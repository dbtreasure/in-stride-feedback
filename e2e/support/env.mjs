// Settings for the automated browser checks. The app under test runs on its
// own port with its own database; nothing here is a real credential.
import { existsSync } from "node:fs";

// Both can be overridden so two checkouts can run their checks at once.
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;
export const E2E_DATABASE_NAME =
  process.env.E2E_DATABASE_NAME ?? "in_stride_feedback_e2e";

/** Used only by the local test server. Not a secret. */
export const E2E_ACCESS_CODE = "e2e-only-access-code-not-a-secret";

/**
 * Email settings of the local test server. The addresses are on a reserved
 * domain and cannot receive mail; the webhook secret is not a secret.
 */
export const E2E_TEST_INBOX = "test-inbox@in-stride.example";
export const E2E_INBOUND_ADDRESS = "feedback@in-stride.example";
export const E2E_WEBHOOK_SECRET = `whsec_${Buffer.from("e2e-only-webhook-secret-not-a-secret").toString("base64")}`;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function developmentUrl() {
  if (!process.env.DATABASE_URL && existsSync(".env.local")) {
    process.loadEnvFile(".env.local");
  }
  // The server under test has DATABASE_URL pointed at the browser-check
  // database, so the development one is handed down under its own name.
  const raw = (
    process.env.E2E_DEVELOPMENT_DATABASE_URL ?? process.env.DATABASE_URL
  )?.trim();
  if (!raw) {
    throw new Error(
      "DATABASE_URL is not set. The browser checks reuse the local development Postgres server; see the Database section of the README.",
    );
  }
  const url = new URL(raw);
  if (!LOOPBACK.has(url.hostname)) {
    throw new Error(
      "Refusing to run browser checks: DATABASE_URL does not point at a local Postgres server.",
    );
  }
  return url;
}

/** A database of the given name on the local development server. */
export function localDatabaseUrl(name) {
  const url = developmentUrl();
  url.pathname = `/${name}`;
  return url.toString();
}

/** Same local server and login as development, different database. */
export function e2eDatabaseUrl() {
  return localDatabaseUrl(E2E_DATABASE_NAME);
}

/** Where to connect to create and drop the browser-check database. */
export function maintenanceDatabaseUrl() {
  const url = developmentUrl();
  if (/_(e2e|test)$/.test(url.pathname)) {
    throw new Error(
      "DATABASE_URL already names a throwaway database; point it at the development database.",
    );
  }
  return url.toString();
}
