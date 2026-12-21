// Runs the hosted database setup command (scripts/hosted-db-setup.mjs) as a
// real process against the real local Postgres, with --allow-local-for-test.
//
// It makes its own throwaway databases (names ending in _test) and its own
// throwaway login with an obviously fake password, and drops them all
// afterwards. The login exists so the password in the connection string is
// one this file knows and can prove never reaches the output. Nothing else on
// the server is read or changed.
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Unique to this run: several checkouts run this file against one local
// server at the same time, and shared names made them drop each other's
// role and databases mid-test.
const RUN = `${process.pid}_${Date.now().toString(36)}`;
const ROLE = `wh_setup_login_${RUN}_test`;
const FAKE_PASSWORD = "FAKE-PASSWORD-never-print-7731";
const WRONG_PASSWORD = "WRONG-FAKE-PASSWORD-never-print-4406";
const TEST_INBOX = "Hosted.Setup.Inbox@in-stride.example";
const DATABASES = {
  guarded: `in_stride_feedback_wh_hs_guarded_${RUN}_test`,
  fresh: `in_stride_feedback_wh_hs_fresh_${RUN}_test`,
  words: `in_stride_feedback_wh_hs_words_${RUN}_test`,
  lived: `in_stride_feedback_wh_hs_lived_${RUN}_test`,
};

const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
  entries: { tag: string }[];
};
const MIGRATIONS = journal.entries.length;

let admin: pg.Client;
let server: { host: string; port: string };
/** Everything the command ever printed, to check for leaks at the end. */
const printed: string[] = [];

function urlFor(database: string, password = FAKE_PASSWORD) {
  return `postgres://${ROLE}:${password}@${server.host}:${server.port}/${database}`;
}

function setup(args: string[], env: Record<string, string>) {
  return new Promise<{ code: number; text: string }>((resolve) => {
    execFile(
      process.execPath,
      ["scripts/hosted-db-setup.mjs", ...args],
      // Only what is listed: the child must not inherit this process's DATABASE_URL.
      { env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", ...env } },
      (error, stdout, stderr) => {
        const text = `${stdout}\n${stderr}`;
        printed.push(text);
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, text });
      },
    );
  });
}

const LOCAL = ["--allow-local-for-test"];
const onTarget = (database: string, ...args: string[]) =>
  setup([...LOCAL, `--confirm-host=${server.host}`, ...args], { DATABASE_URL: urlFor(database) });

async function inDatabase<T>(database: string, work: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: urlFor(database) });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Every table and schema the database holds beyond a brand new one. */
const footprint = (database: string) =>
  inDatabase(database, async (client) => {
    const { rows } = await client.query(
      `select table_schema || '.' || table_name as name from information_schema.tables
        where table_schema not in ('pg_catalog', 'information_schema') order by 1`,
    );
    return rows.map((row) => row.name as string);
  });

const counts = (database: string) =>
  inDatabase(database, async (client) => {
    const { rows } = await client.query(
      `select (select count(*)::int from firms) as firms,
              (select count(*)::int from attorneys) as attorneys,
              (select count(*)::int from personas) as personas,
              (select count(*)::int from tags) as tags,
              (select count(*)::int from reports) as reports,
              (select count(*)::int from jobs) as jobs,
              (select count(*)::int from drizzle.__drizzle_migrations) as migrations`,
    );
    return rows[0] as Record<string, number>;
  });

/** Row versions of every seeded row: any rewrite at all changes this. */
const rowVersions = (database: string) =>
  inDatabase(database, async (client) => {
    const { rows } = await client.query(
      `select 'firms' as t, id::text, xmin::text from firms
       union all select 'attorneys', id::text, xmin::text from attorneys
       union all select 'personas', id::text, xmin::text from personas
       union all select 'tags', id::text, xmin::text from tags
       union all select 'reports', id::text, xmin::text from reports
       order by 1, 2`,
    );
    return rows;
  });

async function dropEverything() {
  for (const name of Object.values(DATABASES)) {
    await admin.query(`drop database if exists ${name} with (force)`);
  }
  await admin.query(`drop role if exists ${ROLE}`);
}

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error("These tests only run against the local Postgres server.");
  }
  server = { host: url.hostname, port: url.port };
  admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  await dropEverything();
  await admin.query(`create role ${ROLE} login password '${FAKE_PASSWORD}'`);
  for (const name of Object.values(DATABASES)) {
    await admin.query(`create database ${name} owner ${ROLE}`);
  }
});

afterAll(async () => {
  await dropEverything();
  await admin.end();
});

describe("hosted database setup command (real Postgres, throwaway databases)", () => {
  it("does nothing on a wrong --confirm-host, a missing variable or the development database name", async () => {
    const wrongHost = await setup([...LOCAL, "--confirm-host=localhost.invalid", "--apply"], {
      DATABASE_URL: urlFor(DATABASES.guarded),
    });
    expect(wrongHost.code).toBe(1);
    expect(wrongHost.text).toContain("--confirm-host does not match");

    const noHost = await setup([...LOCAL, "--apply"], { DATABASE_URL: urlFor(DATABASES.guarded) });
    expect(noHost.code).toBe(1);
    expect(noHost.text).toContain("--confirm-host is required");

    const missing = await setup([...LOCAL, `--confirm-host=${server.host}`, "--apply"], {});
    expect(missing.code).toBe(1);
    expect(missing.text).toContain("DATABASE_URL is not set");

    // The variable named by --url-env is the only one read.
    const otherName = await setup(
      [...LOCAL, `--confirm-host=${server.host}`, "--apply", "--url-env=DATABASE_URL_UNPOOLED"],
      { DATABASE_URL: urlFor(DATABASES.guarded) },
    );
    expect(otherName.code).toBe(1);
    expect(otherName.text).toContain("DATABASE_URL_UNPOOLED is not set");

    const notLocal = await setup([`--confirm-host=${server.host}`, "--apply"], {
      DATABASE_URL: urlFor(DATABASES.guarded),
    });
    expect(notLocal.code).toBe(1);
    expect(notLocal.text).toContain("points at this machine");

    // Refused by name before any connection: the fake login could not open it anyway.
    const development = await onTarget("in_stride_feedback_dev", "--apply");
    expect(development.code).toBe(1);
    expect(development.text).toContain("local development database");

    const asArgument = await setup([...LOCAL, "--apply", urlFor(DATABASES.guarded)], {});
    expect(asArgument.code).toBe(1);

    expect(await footprint(DATABASES.guarded)).toEqual([]);
  });

  it("reports a failed connection without the password, user name or connection string", async () => {
    const { code, text } = await setup([...LOCAL, `--confirm-host=${server.host}`, "--apply"], {
      DATABASE_URL: urlFor(DATABASES.guarded, WRONG_PASSWORD),
    });
    expect(code).toBe(1);
    expect(text).toMatch(/Failed \(28P01\): password authentication failed/);
    expect(text).toContain("Nothing further was done.");
    expect(text).not.toContain(WRONG_PASSWORD);
    expect(text).not.toContain(ROLE);
    expect(await footprint(DATABASES.guarded)).toEqual([]);
  });

  it("dry run is the default, reports what is pending and changes nothing", async () => {
    for (const args of [[], ["--dry-run"]]) {
      const { code, text } = await onTarget(DATABASES.fresh, ...args);
      expect(code).toBe(0);
      expect(text).toContain(`Target: host ${server.host}, database ${DATABASES.fresh} (from DATABASE_URL).`);
      expect(text).toContain(`Migrations: 0 applied, ${MIGRATIONS} checked in, ${MIGRATIONS} pending.`);
      for (const { tag } of journal.entries) expect(text).toContain(`pending: ${tag}`);
      expect(text).toContain("App data: empty of app data");
      expect(text).toContain(`--apply would apply ${MIGRATIONS} migration(s).`);
      expect(text).toContain("--apply would seed the base demo data: 11 firms, 12 attorneys, 3 personas, 8 tags.");
      expect(text).toContain("Dry run: nothing was changed.");
    }
    expect(await footprint(DATABASES.fresh)).toEqual([]);

    const verify = await onTarget(DATABASES.fresh, "--verify");
    expect(verify.code).toBe(1);
    expect(verify.text).toContain("Verify: NOT ready");
    expect(await footprint(DATABASES.fresh)).toEqual([]);
  });

  it("--apply on an empty database migrates and seeds, and running it again is a no-op", async () => {
    const first = await onTarget(DATABASES.fresh, "--apply");
    expect(first.code).toBe(0);
    expect(first.text).toContain(`Applied ${MIGRATIONS} migration(s)`);
    expect(first.text).toContain("Seeded the base demo data: 11 firms, 12 attorneys, 3 personas, 8 tags.");
    expect(first.text).toContain("TEST_INBOX_EMAIL is not set, so the seed's placeholder");
    expect(await counts(DATABASES.fresh)).toEqual({
      firms: 11, attorneys: 12, personas: 3, tags: 8, reports: 0, jobs: 0, migrations: MIGRATIONS,
    });

    const before = await rowVersions(DATABASES.fresh);
    const again = await onTarget(DATABASES.fresh, "--apply");
    expect(again.code).toBe(0);
    expect(again.text).toContain("Migrations: none pending, nothing applied.");
    expect(again.text).toContain("Seed: already seeded. Nothing changed.");
    expect(await rowVersions(DATABASES.fresh)).toEqual(before);
    expect((await counts(DATABASES.fresh)).migrations).toBe(MIGRATIONS);

    const dry = await onTarget(DATABASES.fresh);
    expect(dry.text).toContain(`Migrations: ${MIGRATIONS} applied, ${MIGRATIONS} checked in, 0 pending.`);
    expect(dry.text).toContain("--apply would NOT seed.");

    const verify = await onTarget(DATABASES.fresh, "--verify");
    expect(verify.code).toBe(0);
    expect(verify.text).toContain("Rows: firms 11, attorneys 12, personas 3, tags 8, reports 0.");
    expect(verify.text).toContain("Verify: ready.");
    expect(await rowVersions(DATABASES.fresh)).toEqual(before);

    // A different test inbox would rewrite an attorney: left alone, and said so.
    const otherInbox = await setup([...LOCAL, `--confirm-host=${server.host}`, "--apply"], {
      DATABASE_URL: urlFor(DATABASES.fresh),
      TEST_INBOX_EMAIL: TEST_INBOX,
    });
    expect(otherInbox.code).toBe(0);
    expect(otherInbox.text).toContain("Seed: SKIPPED.");
    expect(await rowVersions(DATABASES.fresh)).toEqual(before);
  });

  it("--with-word-reports adds the raw reports once, with a warning, reading the variable --url-env names", async () => {
    const env = { DATABASE_URL_UNPOOLED: urlFor(DATABASES.words), TEST_INBOX_EMAIL: TEST_INBOX };
    const args = [...LOCAL, `--confirm-host=${server.host}`, "--url-env=DATABASE_URL_UNPOOLED", "--apply", "--with-word-reports"];
    const first = await setup(args, env);
    expect(first.code).toBe(0);
    expect(first.text).toContain("(from DATABASE_URL_UNPOOLED)");
    expect(first.text).toContain("Attorney persona email: taken from TEST_INBOX_EMAIL.");
    expect(first.text.toLowerCase()).not.toContain(TEST_INBOX.toLowerCase());
    expect(first.text).toContain("Inserted 11 raw fictional Word reports");
    expect(first.text).toMatch(/WARNING: .*real AI provider/);
    expect(await counts(DATABASES.words)).toMatchObject({ firms: 11, reports: 11, jobs: 22 });
    await inDatabase(DATABASES.words, async (client) => {
      const { rows } = await client.query("select email from attorneys order by id limit 1");
      expect(rows[0].email).toBe(TEST_INBOX.toLowerCase());
    });

    // Reports exist now: no seed and no second copy of the reports.
    const before = await rowVersions(DATABASES.words);
    const again = await setup(args, env);
    expect(again.code).toBe(0);
    expect(again.text).toContain("Seed: SKIPPED. The database is NOT empty: it already holds reports.");
    expect(again.text).toContain("Word reports: SKIPPED.");
    expect(await rowVersions(DATABASES.words)).toEqual(before);
    expect(await counts(DATABASES.words)).toMatchObject({ reports: 11, jobs: 22 });
  });

  it("a database that already holds reports is migrated but not seeded", async () => {
    // Every migration but the newest, then one report, as an older live database would be.
    const folder = mkdtempSync(join(tmpdir(), "hosted-setup-migrations-"));
    try {
      cpSync("drizzle", folder, { recursive: true });
      writeFileSync(
        join(folder, "meta/_journal.json"),
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, -1) }),
      );
      await inDatabase(DATABASES.lived, async (client) => {
        await migrate(drizzle(client), { migrationsFolder: folder });
        await client.query(
          `insert into reports (reference, submission_key, source, rating)
           values ('ESQ-HSTEST01', 'hosted-setup-test-report', 'form', 'fine')`,
        );
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }

    const dry = await onTarget(DATABASES.lived);
    expect(dry.code).toBe(0);
    expect(dry.text).toContain(`Migrations: ${MIGRATIONS - 1} applied, ${MIGRATIONS} checked in, 1 pending.`);
    expect(dry.text).toContain("App data: NOT empty: it already holds reports.");
    expect(dry.text).toContain("--apply would NOT seed.");

    const applied = await onTarget(DATABASES.lived, "--apply", "--with-word-reports");
    expect(applied.code).toBe(0);
    expect(applied.text).toContain(`Applied 1 migration(s): ${journal.entries.at(-1)?.tag}.`);
    expect(applied.text).toContain("Seed: SKIPPED.");
    expect(applied.text).toContain("Word reports: SKIPPED.");
    expect(await counts(DATABASES.lived)).toEqual({
      firms: 0, attorneys: 0, personas: 0, tags: 0, reports: 1, jobs: 0, migrations: MIGRATIONS,
    });
  });

  it("never printed the password, the user name or a connection string", () => {
    expect(printed.length).toBeGreaterThan(15);
    const everything = printed.join("\n");
    expect(everything).not.toContain(FAKE_PASSWORD);
    expect(everything).not.toContain(WRONG_PASSWORD);
    expect(everything).not.toContain(ROLE);
    expect(everything).not.toMatch(/postgres(ql)?:\/\//);
    expect(everything.toLowerCase()).not.toContain(TEST_INBOX.toLowerCase());
  });
});
