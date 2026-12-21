// Seeds the demo data (firms, attorneys, personas) into the database named
// by DATABASE_URL: `npm run db:seed`. Safe to repeat. Run it after
// `npm run db:migrate`; like migrations, nothing runs it automatically.
import { existsSync } from "node:fs";
import pg from "pg";
import { seedDemoData } from "../lib/demo/seed.mjs";

if (!process.env.DATABASE_URL && existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}
if (!process.env.DATABASE_URL?.trim()) {
  throw new Error("DATABASE_URL is not set. See .env.example.");
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL.trim() });
await client.connect();
try {
  await client.query("begin");
  await seedDemoData(client, process.env);
  await client.query("commit");
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  await client.end();
}

console.log("Demo data is seeded.");
