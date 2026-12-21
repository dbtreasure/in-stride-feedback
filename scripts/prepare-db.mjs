// Recreates a throwaway database from scratch, applies every migration and
// seeds the demo data (firms, attorneys, personas).
//
//   node scripts/prepare-db.mjs            the browser-check database
//   TEST_DATABASE_NAME=x_test node scripts/prepare-db.mjs --test
//
// It only ever drops a database whose name ends in _e2e or _test, on a local
// Postgres server. Development data is never touched.
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import {
  E2E_DATABASE_NAME,
  localDatabaseUrl,
  maintenanceDatabaseUrl,
} from "../e2e/support/env.mjs";
import { seedDemoData } from "../lib/demo/seed.mjs";

const name = process.argv.includes("--test")
  ? process.env.TEST_DATABASE_NAME
  : E2E_DATABASE_NAME;

if (!name || !/^[a-z0-9_]+_(e2e|test)$/.test(name)) {
  throw new Error("A throwaway database name must end in _e2e or _test.");
}

const admin = new pg.Client({ connectionString: maintenanceDatabaseUrl() });
await admin.connect();
try {
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
} finally {
  await admin.end();
}

const pool = new pg.Pool({ connectionString: localDatabaseUrl(name), max: 1 });
try {
  await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  await seedDemoData(pool, process.env);
} finally {
  await pool.end();
}

console.log(`Throwaway database ${name} is ready.`);
