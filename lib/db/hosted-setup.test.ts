// The hosted database setup script (scripts/hosted-db-setup.mjs): what must
// hold without any database. No network, no connection is opened here.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkGuards,
  checkedInMigrations,
  clientConfig,
  main,
  parseArgs,
  readTarget,
  scrub,
} from "../../scripts/hosted-db-setup-core.mjs";

// Obviously fake, on a reserved domain that can never resolve, and put
// together from pieces so no whole connection string sits in the repo.
const FAKE_PASSWORD = "FAKE-PASSWORD-not-a-secret";
const FAKE_USER = "fake_login_name";
const HOSTED_HOST = "db.hosted-setup.invalid";
const hostedUrl = (query = "?sslmode=require") =>
  ["postgres://", FAKE_USER, ":", FAKE_PASSWORD, "@", HOSTED_HOST, "/demo", query].join("");
const localUrl = (database: string) =>
  ["postgres://", FAKE_USER, ":", FAKE_PASSWORD, "@127.0.0.1:1/", database].join("");

async function run(argv: string[], env: Record<string, string>) {
  const lines: string[] = [];
  const code = await main(argv, env, {
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
  });
  return { code, text: lines.join("\n") };
}

describe("nothing automatic runs a migration, a seed or the hosted setup", () => {
  const AUTOMATIC = [
    "build", "prebuild", "postbuild", "vercel-build", "now-build",
    "preinstall", "install", "postinstall", "prepare", "prepublish",
    "dev", "predev", "start", "prestart",
  ];
  const FORBIDDEN = /migrat|seed|hosted-db-setup|prepare-db|db:|drizzle/i;

  it("package.json build and install hooks never reference them", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(scripts.build).toBe("next build");
    for (const name of AUTOMATIC) {
      expect(scripts[name] ?? "", `script "${name}"`).not.toMatch(FORBIDDEN);
    }
    expect(scripts["db:hosted:setup"]).toBe("node scripts/hosted-db-setup.mjs");
  });

  it("vercel.json, if there is one, has no command that references them", () => {
    if (!existsSync("vercel.json")) return;
    const config = JSON.parse(readFileSync("vercel.json", "utf8")) as Record<string, unknown>;
    for (const key of ["buildCommand", "installCommand", "devCommand", "ignoreCommand"]) {
      expect(String(config[key] ?? ""), key).not.toMatch(FORBIDDEN);
    }
    expect(JSON.stringify(config)).not.toMatch(/hosted-db-setup/);
  });
});

describe("hosted setup arguments", () => {
  it("is a dry run on DATABASE_URL unless told otherwise", () => {
    expect(parseArgs(["--confirm-host=Example.INVALID"])).toEqual({
      mode: "dry-run",
      confirmHost: "example.invalid",
      urlEnv: "DATABASE_URL",
      withWordReports: false,
      allowLocalForTest: false,
    });
    expect(parseArgs(["--apply", "--url-env=DATABASE_URL_UNPOOLED"])).toMatchObject({
      mode: "apply",
      urlEnv: "DATABASE_URL_UNPOOLED",
    });
  });

  it("has no reset option and refuses anything it does not know", () => {
    for (const arg of ["--reset", "--drop", "--force", "--truncate", "--yes"]) {
      expect(() => parseArgs([arg])).toThrow(/Unrecognised argument/);
    }
    expect(() => parseArgs(["--apply", "--verify"])).toThrow(/Choose one/);
    expect(() => parseArgs(["--with-word-reports"])).toThrow(/--apply/);
  });

  it("refuses a connection string on the command line without repeating it", async () => {
    for (const argv of [[hostedUrl()], [`--url-env=${hostedUrl()}`], [`--url=${hostedUrl()}`]]) {
      const { code, text } = await run(argv, {});
      expect(code).toBe(1);
      expect(text).not.toContain(FAKE_PASSWORD);
      expect(text).not.toContain(FAKE_USER);
      expect(text).not.toContain(HOSTED_HOST);
    }
  });
});

describe("hosted setup guard rails (no connection is opened)", () => {
  const refused = async (argv: string[], env: Record<string, string>, message: RegExp) => {
    const { code, text } = await run(argv, env);
    expect(code).toBe(1);
    expect(text).toMatch(message);
    expect(text).toContain("Nothing further was done.");
    expect(text).not.toContain(FAKE_PASSWORD);
    expect(text).not.toContain(FAKE_USER);
    expect(text).not.toContain("postgres://");
  };

  it("needs the connection string in the environment", async () => {
    await refused([`--confirm-host=${HOSTED_HOST}`, "--apply"], {}, /DATABASE_URL is not set/);
    await refused(
      [`--confirm-host=${HOSTED_HOST}`, "--url-env=DATABASE_URL_UNPOOLED"],
      { DATABASE_URL: hostedUrl() },
      /DATABASE_URL_UNPOOLED is not set/,
    );
    await refused(
      [`--confirm-host=${HOSTED_HOST}`],
      { DATABASE_URL: `${FAKE_PASSWORD} is not a url` },
      /does not hold a Postgres connection string/,
    );
  });

  it("needs --confirm-host to equal the host, and names only host and database", async () => {
    await refused(["--apply"], { DATABASE_URL: hostedUrl() }, /--confirm-host is required.*db\.hosted-setup\.invalid, database demo/);
    await refused(
      ["--apply", "--confirm-host=other.hosted-setup.invalid"],
      { DATABASE_URL: hostedUrl() },
      /--confirm-host does not match/,
    );
  });

  it("refuses this machine, and the development database always", async () => {
    await refused(
      ["--confirm-host=127.0.0.1"],
      { DATABASE_URL: localUrl("anything_test") },
      /points at this machine/,
    );
    await refused(
      ["--confirm-host=127.0.0.1", "--allow-local-for-test"],
      { DATABASE_URL: localUrl("in_stride_feedback_dev") },
      /local development database/,
    );
    await refused(
      ["--confirm-host=127.0.0.1", "--allow-local-for-test"],
      { DATABASE_URL: localUrl("not_a_throwaway") },
      /ends in _test/,
    );
    await refused(
      [`--confirm-host=${HOSTED_HOST}`, "--allow-local-for-test"],
      { DATABASE_URL: hostedUrl() },
      /loopback test database only/,
    );
    const dev = readTarget(
      { DATABASE_URL: hostedUrl().replace("/demo", "/in_stride_feedback_dev") },
      "DATABASE_URL",
    );
    expect(() =>
      checkGuards(dev, parseArgs([`--confirm-host=${HOSTED_HOST}`])),
    ).toThrow(/local development database/);
  });

  it("requires verified TLS for a hosted database", async () => {
    const options = parseArgs([`--confirm-host=${HOSTED_HOST}`]);
    for (const query of ["?sslmode=require", ""]) {
      const target = readTarget({ DATABASE_URL: hostedUrl(query) }, "DATABASE_URL");
      expect(() => checkGuards(target, options)).not.toThrow();
      expect(clientConfig(target).ssl).toEqual({ rejectUnauthorized: true });
    }
    for (const query of [
      "?sslmode=disable",
      "?sslmode=no-verify",
      "?sslmode=allow",
      "?sslmode=require&uselibpqcompat=true",
    ]) {
      await refused(
        [`--confirm-host=${HOSTED_HOST}`],
        { DATABASE_URL: hostedUrl(query) },
        /without full TLS certificate verification/,
      );
    }
    const local = readTarget({ DATABASE_URL: localUrl("x_test") }, "DATABASE_URL");
    expect(clientConfig(local).ssl).toBeUndefined();
  });
});

describe("hosted setup output and migrations", () => {
  it("scrubs the connection string, password and user name from text", () => {
    const { secrets } = readTarget({ DATABASE_URL: hostedUrl() }, "DATABASE_URL");
    const another = ["postgresql", "://someone:else@", "elsewhere.invalid/db"].join("");
    const clean = scrub(
      `password authentication failed for user "${FAKE_USER}" at ${hostedUrl()} (${FAKE_PASSWORD}) and ${another}`,
      secrets,
    );
    expect(clean).not.toContain(FAKE_USER);
    expect(clean).not.toContain(FAKE_PASSWORD);
    expect(clean).not.toMatch(/postgres(ql)?:\/\//);
    expect(clean).not.toContain("elsewhere");
  });

  it("finds every checked-in migration, none of which drops or deletes data", () => {
    const migrations = checkedInMigrations();
    expect(migrations.length).toBeGreaterThanOrEqual(10);
    expect(migrations.at(0)?.tag).toBe("0000_create_reports");
    expect(migrations.filter((migration) => migration.destructive)).toEqual([]);
  });
});
