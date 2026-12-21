// REHEARSAL ONLY: `npm run db:seed:rehearsal-groups`.
//
// Writes the eleven Word reports already sorted into two approved feedback
// groups, marked as rehearsal data, into the database named by DATABASE_URL.
// No AI run and no staff decision is behind these groups, so they prove
// nothing about grouping and no check may use them. For the real path use
// `npm run db:seed:word-reports` and approve the proposals as a triager.
import { existsSync } from "node:fs";
import pg from "pg";
import { seedRehearsalGroups } from "../lib/demo/rehearsal-groups.mjs";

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
  await seedRehearsalGroups(client, process.env);
  await client.query("commit");
  console.log("REHEARSAL data seeded: two preapproved groups, labelled as rehearsal. Not proof of grouping.");
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  await client.end();
}
