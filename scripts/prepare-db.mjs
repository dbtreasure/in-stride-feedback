// Recreates a throwaway database from scratch, applies every migration and
// seeds the demo data (firms, attorneys, personas).
//
//   node scripts/prepare-db.mjs            the browser-check database
//   node scripts/prepare-db.mjs --test     the database suite for this checkout
//
// It only ever drops a database whose name ends in _e2e or _test, on a local
// Postgres server. Development data is never touched.
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { databaseTarget } from "../e2e/support/env.mjs";
import { seedDemoData } from "../lib/demo/seed.mjs";

const { name, url, maintenanceUrl } = databaseTarget(process.argv.includes("--test") ? "test" : "e2e");
const admin = new pg.Client({ connectionString: maintenanceUrl });
await admin.connect();
try {
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.query(`CREATE DATABASE ${name}`);
} finally {
  await admin.end();
}

const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  await seedDemoData(pool, process.env);
} finally {
  await pool.end();
}

console.log(`Throwaway database ${name} is ready.`);
