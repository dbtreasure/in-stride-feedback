// Settings for the automated browser checks. The app under test runs on its
// own port with its own database; nothing here is a real credential.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

// Override the browser port and database for concurrent checkouts.
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;

/** Used only by the local test server. Not a secret. */
export const E2E_ACCESS_CODE = "e2e-only-access-code-not-a-secret";

/**
 * Email settings of the local test server. The addresses are on a reserved
 * domain and cannot receive mail; the webhook secret is not a secret.
 */
export const E2E_TEST_INBOX = "test-inbox@in-stride.example";
export const E2E_INBOUND_ADDRESS = "feedback@in-stride.example";
export const E2E_WEBHOOK_SECRET = `whsec_${Buffer.from("e2e-only-webhook-secret-not-a-secret").toString("base64")}`;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** One target for creation, migration, seeding and every test connection. */
export function databaseTarget(kind, env = process.env, checkout = process.cwd()) {
  const checkoutId = createHash("sha256").update(checkout).digest("hex").slice(0, 16);
  const name = kind === "test"
    ? env.TEST_DATABASE_NAME ?? `in_stride_feedback_${checkoutId}_test`
    : env.E2E_DATABASE_NAME ?? "in_stride_feedback_e2e";
  // The name is interpolated into DDL. Postgres silently truncates long
  // identifiers to 63 bytes, which can drop the suffix or collide with dev.
  if (!/^[a-z_][a-z0-9_]*$/.test(name) || name.length > 63 || !name.endsWith(`_${kind}`)) {
    throw new Error(
      `${kind.toUpperCase()}_DATABASE_NAME must be a lowercase SQL identifier of at most 63 characters ending in _${kind}.`,
    );
  }

  // Playwright passes a separate maintenance URL to its web server because
  // that process already points DATABASE_URL at the isolated database.
  const raw = (kind === "e2e" ? env.E2E_DEVELOPMENT_DATABASE_URL : undefined)
    ?? env.DATABASE_URL
    ?? (existsSync(".env.local") ? parseEnv(readFileSync(".env.local", "utf8")).DATABASE_URL : undefined);
  if (!raw?.trim()) throw new Error("DATABASE_URL is not set.");
  if (!URL.canParse(raw)) throw new Error("Invalid DATABASE_URL.");
  const url = new URL(raw);

  // pg can override the URL host via query parameters. Require a plain,
  // unambiguous development path, including when DATABASE_URL is encoded.
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !LOOPBACK.has(url.hostname) ||
    url.search || url.hash ||
    !/^\/[a-z0-9_.-]{1,63}$/i.test(url.pathname) ||
    /_(test|e2e)$/i.test(url.pathname)
  ) {
    throw new Error("DATABASE_URL must name a local Postgres development database without query parameters or a test suffix.");
  }
  url.pathname = "/postgres";
  const maintenanceUrl = url.toString();
  url.pathname = `/${name}`;
  return { name, url: url.toString(), maintenanceUrl };
}

export function e2eDatabaseUrl() {
  return databaseTarget("e2e").url;
}

export function maintenanceDatabaseUrl() {
  return databaseTarget("e2e").maintenanceUrl;
}
