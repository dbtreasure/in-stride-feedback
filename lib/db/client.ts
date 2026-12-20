// Server only. DATABASE_URL must never be exposed to the browser: do not
// import this module from a client component.
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;

export interface DbHandle {
  db: Db;
  /** Closes every connection. Call when a script or test is finished. */
  close: () => Promise<void>;
}

export class MissingDatabaseConfigError extends Error {
  constructor() {
    super(
      "DATABASE_URL is not set on the server. Add it to .env.local (see .env.example) and restart.",
    );
    this.name = "MissingDatabaseConfigError";
  }
}

/** Opens a new connection pool. Each call is independent of any other. */
export function connect(url: string | undefined): DbHandle {
  if (!url?.trim()) throw new MissingDatabaseConfigError();
  const pool = new Pool({ connectionString: url.trim(), max: 5 });
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}

let shared: DbHandle | undefined;

/** The app's shared pool, opened on first use. */
export function getDb(): Db {
  shared ??= connect(process.env.DATABASE_URL);
  return shared.db;
}
