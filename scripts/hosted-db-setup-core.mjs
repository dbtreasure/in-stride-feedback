// Migrates and seeds a NEW, EMPTY hosted Postgres database. The command line
// is scripts/hosted-db-setup.mjs (`npm run db:hosted:setup`); the operator
// steps are in docs/hosted-db-setup.md. Nothing runs this automatically: not
// the build, not install, not a deployment.
//
// What it will never do: drop, truncate, delete or reset anything; read an
// env file; take the connection string as an argument; print the connection
// string, the password or the user name. It prints the host name and the
// database name only.
//
// Plain JavaScript so the script can load it without a build step (types in
// hosted-db-setup-core.d.mts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { DEMO_FIRMS, DEMO_PERSONAS, demoAttorneys } from "../lib/demo/data.mjs";
import { seedDemoData } from "../lib/demo/seed.mjs";
import { seedWordReports } from "../lib/demo/word-reports.mjs";
import { REPORT_TAGS } from "../lib/tags/catalog.mjs";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url));

/** The local development database. Never a target, whatever the flags. */
export const DEVELOPMENT_DATABASE_NAME = "in_stride_feedback_dev";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
/** The tables that must be empty for a database to count as fresh. */
const APP_TABLES = ["reports", "firms", "attorneys", "personas"];
const COUNTED_TABLES = ["firms", "attorneys", "personas", "tags", "reports"];
/** sslmode values that switch encryption or certificate checks off in `pg`. */
const WEAK_SSL_MODES = new Set(["disable", "allow", "no-verify"]);
const DESTRUCTIVE_SQL =
  /\b(drop\s+(table|column|schema|database)|truncate|delete\s+from)\b/i;

export const USAGE = `Usage: npm run db:hosted:setup -- --confirm-host=<hostname> [options]

Migrates and seeds a new, empty hosted Postgres database. The connection
string is read from an environment variable and never from the command line.

  --confirm-host=<hostname>  Required. Must equal the host in the connection string.
  --url-env=<NAME>           Environment variable NAME to read. Default DATABASE_URL.
  --dry-run                  Report only, change nothing. This is the default.
  --apply                    Apply pending migrations and seed a fresh database.
  --verify                   Report row counts and migration state, change nothing.
  --with-word-reports        With --apply: also insert the eleven raw fictional Word reports.
  --allow-local-for-test     Automated tests only: allow a loopback database ending in _test.

See docs/hosted-db-setup.md.`;

/** A refusal or a usage mistake. Its message is safe to print as it is. */
export class SetupRefusal extends Error {
  constructor(message) {
    super(message);
    this.name = "SetupRefusal";
  }
}

/**
 * @param {readonly string[]} argv
 */
export function parseArgs(argv) {
  const options = {
    mode: "dry-run",
    confirmHost: undefined,
    urlEnv: "DATABASE_URL",
    withWordReports: false,
    allowLocalForTest: false,
  };
  const modes = new Set();
  for (const arg of argv) {
    if (arg === "--dry-run" || arg === "--apply" || arg === "--verify") {
      modes.add(arg.slice(2));
    } else if (arg === "--with-word-reports") {
      options.withWordReports = true;
    } else if (arg === "--allow-local-for-test") {
      options.allowLocalForTest = true;
    } else if (arg.startsWith("--confirm-host=")) {
      options.confirmHost = arg.slice("--confirm-host=".length).trim().toLowerCase();
    } else if (arg.startsWith("--url-env=")) {
      options.urlEnv = arg.slice("--url-env=".length);
    } else {
      // The argument is not echoed: it could be a connection string.
      throw new SetupRefusal(
        "Unrecognised argument. The connection string is never passed on the command line; name its environment variable with --url-env=<NAME>.",
      );
    }
  }
  if (modes.size > 1) {
    throw new SetupRefusal("Choose one of --dry-run, --apply and --verify.");
  }
  if (modes.size === 1) options.mode = [...modes][0];
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.urlEnv)) {
    throw new SetupRefusal(
      "--url-env takes the NAME of an environment variable (letters, digits and underscores), never its value.",
    );
  }
  if (options.withWordReports && options.mode !== "apply") {
    throw new SetupRefusal("--with-word-reports only has a meaning with --apply.");
  }
  return options;
}

/**
 * Reads and takes apart the connection string held in the named environment
 * variable. Nothing here is printed except `host` and `database`.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} urlEnv
 */
export function readTarget(env, urlEnv) {
  const raw = env[urlEnv]?.trim();
  if (!raw) {
    throw new SetupRefusal(
      `${urlEnv} is not set in this process's environment. This script reads no env file; see docs/hosted-db-setup.md.`,
    );
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  if (!url || !/^postgres(ql)?:$/.test(url.protocol) || !url.hostname) {
    throw new SetupRefusal(
      `${urlEnv} does not hold a Postgres connection string. (Vercel does not hand back the value of a Secret variable.)`,
    );
  }
  const decode = (text) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return {
    raw,
    host,
    database: decode(url.pathname.replace(/^\//, "")),
    isLocal: LOOPBACK_HOSTS.has(host),
    sslmode: url.searchParams.get("sslmode")?.toLowerCase(),
    libpqCompat: url.searchParams.get("uselibpqcompat") === "true",
    secrets: [raw, url.password, decode(url.password), url.username, decode(url.username)],
  };
}

/**
 * Every check that must pass before a connection is even opened.
 *
 * @param {ReturnType<typeof readTarget>} target
 * @param {ReturnType<typeof parseArgs>} options
 */
export function checkGuards(target, options) {
  if (!target.database) {
    throw new SetupRefusal(`${options.urlEnv} names no database.`);
  }
  if (target.database === DEVELOPMENT_DATABASE_NAME) {
    throw new SetupRefusal(
      `Refusing: ${DEVELOPMENT_DATABASE_NAME} is the local development database. Use npm run db:migrate and npm run db:seed for it.`,
    );
  }
  if (target.isLocal) {
    if (!options.allowLocalForTest) {
      throw new SetupRefusal(
        `Refusing: ${options.urlEnv} points at this machine (${target.host}). This script is for a hosted database.`,
      );
    }
    if (!target.database.endsWith("_test")) {
      throw new SetupRefusal(
        "Refusing: --allow-local-for-test only accepts a database whose name ends in _test.",
      );
    }
  } else if (options.allowLocalForTest) {
    throw new SetupRefusal("Refusing: --allow-local-for-test is for a loopback test database only.");
  }
  if (!options.confirmHost) {
    throw new SetupRefusal(
      `--confirm-host is required. ${options.urlEnv} points at host ${target.host}, database ${target.database}. If that is the database you mean, run again with --confirm-host=${target.host}`,
    );
  }
  if (options.confirmHost !== target.host) {
    throw new SetupRefusal(
      `Refusing: --confirm-host does not match. ${options.urlEnv} points at host ${target.host}, database ${target.database}.`,
    );
  }
  if (!target.isLocal && (WEAK_SSL_MODES.has(target.sslmode ?? "") || target.libpqCompat)) {
    throw new SetupRefusal(
      `Refusing: ${options.urlEnv} asks for a connection without full TLS certificate verification (sslmode or uselibpqcompat).`,
    );
  }
}

/**
 * The `pg` client settings. A hosted target always gets TLS with certificate
 * verification; a loopback test database gets none.
 *
 * @param {ReturnType<typeof readTarget>} target
 */
export function clientConfig(target) {
  return {
    connectionString: target.raw,
    connectionTimeoutMillis: 15_000,
    ...(target.isLocal ? {} : { ssl: { rejectUnauthorized: true } }),
  };
}

/**
 * Removes the connection string, password and user name from text that is
 * about to be printed.
 *
 * @param {string} text
 * @param {readonly string[]} secrets
 */
export function scrub(text, secrets) {
  let clean = text;
  // Longest first, so the whole URL goes before the pieces inside it.
  for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) {
    if (secret) clean = clean.split(secret).join("[redacted]");
  }
  return clean.replace(/postgres(ql)?:\/\/\S+/gi, "[redacted]");
}

/** The checked-in migrations, oldest first, as the Drizzle journal lists them. */
export function checkedInMigrations(folder = MIGRATIONS_FOLDER) {
  const journal = JSON.parse(readFileSync(`${folder}/meta/_journal.json`, "utf8"));
  return journal.entries.map((entry) => ({
    tag: entry.tag,
    when: entry.when,
    destructive: DESTRUCTIVE_SQL.test(readFileSync(`${folder}/${entry.tag}.sql`, "utf8")),
  }));
}

const sameRows = (found, expected) => {
  const key = (rows) => rows.map((row) => JSON.stringify(row)).sort().join("\n");
  return key(found) === key(expected);
};

/**
 * Reads the state of the database. Only SELECTs.
 *
 * @param {pg.Client} client
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export async function inspect(client, env) {
  const exists = async (name) =>
    (await client.query("select to_regclass($1) is not null as present", [name])).rows[0].present;

  let lastApplied;
  let appliedCount = 0;
  if (await exists("drizzle.__drizzle_migrations")) {
    const { rows } = await client.query(
      "select count(*)::int as applied, max(created_at) as last from drizzle.__drizzle_migrations",
    );
    appliedCount = rows[0].applied;
    lastApplied = rows[0].last === null ? undefined : Number(rows[0].last);
  }
  // The same rule the Drizzle migrator applies: everything newer than the
  // newest applied migration is pending.
  const migrations = checkedInMigrations();
  const pending = migrations.filter(
    (migration) => lastApplied === undefined || lastApplied < migration.when,
  );

  /** @type {Record<string, number | null>} A null count means the table does not exist yet. */
  const counts = {};
  for (const table of COUNTED_TABLES) {
    counts[table] = (await exists(`public.${table}`))
      ? (await client.query(`select count(*)::int as n from ${table}`)).rows[0].n
      : null;
  }

  let seedState;
  if ((counts.reports ?? 0) > 0) {
    seedState = "has-reports";
  } else if (APP_TABLES.every((table) => !counts[table])) {
    seedState = "fresh";
  } else {
    const firms = await client.query(
      "select id, name, monthly_recurring_revenue_cents as cents from firms",
    );
    const attorneys = await client.query("select id, firm_id, name, email from attorneys");
    const personas = await client.query("select id, role, name, attorney_id from personas");
    const identical =
      sameRows(
        firms.rows.map((row) => [row.id, row.name, Number(row.cents)]),
        DEMO_FIRMS.map((firm) => [firm.id, firm.name, firm.monthlyRecurringRevenueCents]),
      ) &&
      sameRows(
        attorneys.rows.map((row) => [row.id, row.firm_id, row.name, row.email]),
        demoAttorneys(env).map((a) => [a.id, a.firmId, a.name, a.email]),
      ) &&
      sameRows(
        personas.rows.map((row) => [row.id, row.role, row.name, row.attorney_id]),
        DEMO_PERSONAS.map((p) => [p.id, p.role, p.name, p.attorneyId ?? null]),
      );
    seedState = identical ? "seeded" : "other-data";
  }

  return { total: migrations.length, appliedCount, pending, counts, seedState };
}

const SEED_STATE_TEXT = {
  fresh: "empty of app data (no reports, firms, attorneys or personas)",
  seeded: "already seeded with the base demo data, no reports",
  "has-reports": "NOT empty: it already holds reports",
  "other-data":
    "NOT empty: it holds firms, attorneys or personas that are not the base demo seed for this environment (a different TEST_INBOX_EMAIL counts)",
};

const WORD_REPORTS_WARNING =
  "WARNING: each Word report is inserted with pending assessment jobs. They run the next time the hosted Inbox is used and will call the real AI provider.";

function describe(state, write) {
  write(
    `Migrations: ${state.appliedCount} applied, ${state.total} checked in, ${state.pending.length} pending.`,
  );
  for (const migration of state.pending) write(`  pending: ${migration.tag}`);
  const counts = COUNTED_TABLES.map(
    (table) => `${table} ${state.counts[table] ?? "(no table yet)"}`,
  ).join(", ");
  write(`Rows: ${counts}.`);
  write(`App data: ${SEED_STATE_TEXT[state.seedState]}.`);
}

/**
 * The whole command. Returns the process exit code and never throws.
 *
 * @param {readonly string[]} argv Arguments after the script name.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {{ out: (line: string) => void, err: (line: string) => void }} io
 */
export async function main(argv, env, io) {
  let secrets = [];
  const write = (line) => io.out(scrub(line, secrets));
  try {
    if (argv.includes("--help") || argv.includes("-h")) {
      io.out(USAGE);
      return 0;
    }
    const options = parseArgs(argv);
    const target = readTarget(env, options.urlEnv);
    secrets = target.secrets;
    checkGuards(target, options);

    // From here on the only things printed about the target are these two.
    io.out(`Target: host ${target.host}, database ${target.database} (from ${options.urlEnv}).`);
    io.out(
      target.isLocal
        ? "TLS: off (loopback test database)."
        : "TLS: required, server certificate verified.",
    );
    io.out(
      env.TEST_INBOX_EMAIL?.trim()
        ? "Attorney persona email: taken from TEST_INBOX_EMAIL."
        : "Attorney persona email: TEST_INBOX_EMAIL is not set, so the seed's placeholder (cannot receive mail) is used.",
    );

    const client = new pg.Client(clientConfig(target));
    // `pg` lets the connection string override the settings object, so check
    // what it actually resolved before any byte is sent.
    const ssl = client.connectionParameters.ssl;
    if (!target.isLocal && (!ssl || ssl.rejectUnauthorized === false)) {
      throw new SetupRefusal("Refusing: TLS with certificate verification could not be ensured.");
    }
    // A dropped connection must not surface as an unhandled error event.
    client.on("error", () => {});
    await client.connect();
    try {
      if (options.mode === "apply") return await apply(client, env, options, write);

      await client.query("begin transaction read only");
      let state;
      try {
        state = await inspect(client, env);
      } finally {
        await client.query("rollback");
      }
      describe(state, write);
      return options.mode === "verify" ? verify(state, write) : dryRun(state, write);
    } finally {
      await client.end();
    }
  } catch (error) {
    if (error instanceof SetupRefusal) {
      io.err(scrub(error.message, secrets));
    } else {
      const code = typeof error?.code === "string" ? ` (${error.code})` : "";
      const message = error instanceof Error ? error.message : "unknown error";
      io.err(scrub(`Failed${code}: ${message}`, secrets));
    }
    io.err("Nothing further was done.");
    return 1;
  }
}

function destructive(state) {
  return state.pending.filter((migration) => migration.destructive).map((m) => m.tag);
}

function dryRun(state, write) {
  const blocked = destructive(state);
  if (blocked.length > 0) {
    write(`--apply would REFUSE: pending migrations drop or delete data: ${blocked.join(", ")}.`);
  } else {
    write(
      state.pending.length > 0
        ? `--apply would apply ${state.pending.length} migration(s).`
        : "--apply would apply no migration.",
    );
    write(
      state.seedState === "fresh"
        ? `--apply would seed the base demo data: ${DEMO_FIRMS.length} firms, ${demoAttorneys({}).length} attorneys, ${DEMO_PERSONAS.length} personas, ${REPORT_TAGS.length} tags.`
        : "--apply would NOT seed.",
    );
  }
  write("Dry run: nothing was changed. Add --apply to write.");
  return 0;
}

function verify(state, write) {
  const problems = [];
  if (state.pending.length > 0) problems.push(`${state.pending.length} migration(s) pending`);
  if (state.counts.firms !== DEMO_FIRMS.length) problems.push("firms are not the base seed");
  if (state.counts.personas !== DEMO_PERSONAS.length) problems.push("personas are not the base seed");
  if (!state.counts.tags) problems.push("no tags");
  if (problems.length > 0) {
    write(`Verify: NOT ready: ${problems.join("; ")}.`);
    return 1;
  }
  write("Verify: ready. Nothing was changed.");
  return 0;
}

async function apply(client, env, options, write) {
  const before = await inspect(client, env);
  const blocked = destructive(before);
  if (blocked.length > 0) {
    throw new SetupRefusal(
      `Refusing: pending migrations drop or delete data, which this script never does: ${blocked.join(", ")}.`,
    );
  }

  // Forward only. The migrator skips what is already applied and runs the
  // rest in one transaction.
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  write(
    before.pending.length > 0
      ? `Applied ${before.pending.length} migration(s): ${before.pending.map((m) => m.tag).join(", ")}.`
      : "Migrations: none pending, nothing applied.",
  );

  // Decide and seed inside one transaction, with the tables locked against
  // writers, so a database that gains rows meanwhile is not seeded over.
  await client.query("begin");
  try {
    await client.query(
      `lock table ${APP_TABLES.join(", ")} in share row exclusive mode`,
    );
    const state = await inspect(client, env);
    if (state.seedState === "fresh") {
      await seedDemoData(client, env);
      write(
        `Seeded the base demo data: ${DEMO_FIRMS.length} firms, ${demoAttorneys(env).length} attorneys, ${DEMO_PERSONAS.length} personas, ${REPORT_TAGS.length} tags.`,
      );
    } else if (state.seedState === "seeded") {
      write("Seed: already seeded. Nothing changed.");
    } else {
      write(`Seed: SKIPPED. The database is ${SEED_STATE_TEXT[state.seedState]}.`);
    }

    if (options.withWordReports) {
      if (state.seedState === "fresh" || state.seedState === "seeded") {
        const { inserted } = await seedWordReports(client, env);
        write(`Inserted ${inserted} raw fictional Word reports with their pending jobs.`);
        write(WORD_REPORTS_WARNING);
      } else {
        write("Word reports: SKIPPED. They are only inserted when there are no reports and the base seed is in place.");
      }
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }

  describe(await inspect(client, env), write);
  write("Done.");
  return 0;
}
