// Inserts the eleven fictional Word export reports raw, each with the pending
// background jobs a submitted report gets, into the database named by
// DATABASE_URL: `npm run db:seed:word-reports`. Run it after `npm run db:seed`.
// Safe to repeat.
//
// Nothing is tagged or grouped by this script. The jobs run the next time the
// Inbox is used, through whichever providers the server is running with: the
// real model, or the scripted fake in fake provider mode. A triager then
// approves what was proposed.
import { existsSync } from "node:fs";
import pg from "pg";
import { seedWordReports } from "../lib/demo/word-reports.mjs";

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
  const { inserted } = await seedWordReports(client, process.env);
  await client.query("commit");
  console.log(
    `${inserted} raw Word reports inserted with their pending jobs. Open the Inbox to run the jobs.`,
  );
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  await client.end();
}
