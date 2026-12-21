# Hosted database setup

How to migrate and seed a **new, empty** hosted Postgres database (Neon, attached to the Vercel project) with `npm run db:hosted:setup`. Every value below is a placeholder. Do not paste a real connection string, password or host into this file, a ticket, a chat or a commit.

## What the command does and does not do

- **Not run on build.** No build, install or deployment step calls it or any migration. A unit test (`lib/db/hosted-setup.test.ts`) fails if `build`, `postinstall`, `prepare` or a `vercel.json` command ever references a migration, a seed or this script. You run it by hand.
- **Never resets.** It applies the forward migrations in `drizzle/` and nothing else. It has no reset, drop, truncate or delete, and it refuses to apply a pending migration that contains one. Running it again skips what is already applied.
- **Seeds fictional data only, and only into a fresh database.** The base seed is the invented firms, attorneys, three personas and the tag list (`lib/demo/data.mjs`, `lib/tags/catalog.mjs`). It is written only when `reports`, `firms`, `attorneys` and `personas` are all empty. If the same base seed is already there it says "already seeded" and changes nothing. If anything else is there it skips seeding and says so.
- **Dry run by default.** Without `--apply` it connects, reports and changes nothing (the inspection runs in a read-only transaction).
- **Says which database.** `--confirm-host=<hostname>` is required and must equal the host in the connection string, or nothing happens.
- **Keeps the credentials out of sight.** The connection string comes from an environment variable of the process. The script reads no env file, takes no connection string as an argument, and prints only the host name and the database name. Errors are scrubbed.
- **TLS.** A hosted host is always connected to with TLS and certificate verification. A connection string that turns either off is refused.
- **Refuses the wrong target.** Loopback hosts and the local development database `in_stride_feedback_dev` are refused.
- **Production promotion is separate.** This prepares a database. Deploying or promoting the app to production is a different step that the owner controls.

## Options

| Option | Meaning |
| --- | --- |
| `--confirm-host=<hostname>` | Required. The host you mean. Must equal the host in the connection string. |
| `--url-env=<NAME>` | The NAME of the environment variable to read. Default `DATABASE_URL`. Never the value. |
| `--dry-run` | Report only. The default. |
| `--apply` | Apply pending migrations, then seed if the database is fresh. |
| `--verify` | Report migration state and row counts of firms, attorneys, personas, tags and reports. Changes nothing. Exit code 1 if migrations are pending or the base seed is missing. |
| `--with-word-reports` | With `--apply`: also insert the eleven raw fictional Word reports, only when there are no reports. **Each one gets pending assessment jobs, which run the next time the hosted Inbox is used and call the real AI provider.** Leave it off unless you want that. |

Exit code 0 means success or a clean dry run. Anything else means a refusal or an error, with the reason printed.

## Which variable: pooled or direct

The Vercel-managed Neon integration injects, among others:

- `DATABASE_URL`: the pooled connection string (PgBouncer). The app uses this one.
- `DATABASE_URL_UNPOOLED`: the direct connection string.

Neon says direct connections are the ones to use for schema migrations, so run this command with `--url-env=DATABASE_URL_UNPOOLED`. The two strings have **different hosts**: the pooled host has `-pooler` after the endpoint id. `--confirm-host` must be the host of the variable you chose, so for the direct string it is the host *without* `-pooler`. Both reach the same database.

If the integration was installed with a custom prefix, the names carry it (for example `<PREFIX>_DATABASE_URL_UNPOOLED`); pass that name to `--url-env`.

## Steps

Do these in the main checkout, which must be linked to the Vercel project (`vercel link`, once; it writes the git-ignored `.vercel/`). Installing the CLI, logging in and linking are yours to do; nothing in this repository does them.

Placeholders: `<direct-host>` is the host of the direct connection string, which you can read in the Neon console or from the dry run's refusal message.

### 1. Find the host

Run with no `--confirm-host`. It stops with a refusal (exit code 1, by design), connects to nothing, changes nothing, and tells you the host and database name the variable points at:

```bash
vercel env run -e production -- node scripts/hosted-db-setup.mjs --url-env=DATABASE_URL_UNPOOLED
```

Check that host against the Neon console. It must be the new demo database and nothing else.

### 2. Dry run

```bash
vercel env run -e production -- node scripts/hosted-db-setup.mjs --url-env=DATABASE_URL_UNPOOLED --confirm-host=<direct-host>
```

Read the output: the host and database, the list of pending migrations (all of them, on a new database), and the line that says whether the database is empty of app data. Stop if any of it is not what you expect.

### 3. Apply

```bash
vercel env run -e production -- node scripts/hosted-db-setup.mjs --url-env=DATABASE_URL_UNPOOLED --confirm-host=<direct-host> --apply
```

The attorney persona's email is taken from `TEST_INBOX_EMAIL` if the production environment has it. If not, the seed's placeholder address, which cannot receive mail, is used. The output says which case applied without printing the address. Set `TEST_INBOX_EMAIL` in Vercel before this step if the demo should send receipts; a later run will not rewrite a seeded attorney.

### 4. Verify

```bash
vercel env run -e production -- node scripts/hosted-db-setup.mjs --url-env=DATABASE_URL_UNPOOLED --confirm-host=<direct-host> --verify
```

Expect every migration applied and none pending, 11 firms, 12 attorneys, 3 personas, 8 tags, 0 reports, and `Verify: ready.`

### 5. Clean up

With `vercel env run` nothing was written to disk, so there is nothing to delete. If you used the fallback below, delete its file now.

## Fallback: a git-ignored env file

Use this only if `vercel env run` is not available in your CLI version.

```bash
vercel env pull .env.hosted-setup.local --environment=production
```

```bash
node --env-file=.env.hosted-setup.local scripts/hosted-db-setup.mjs --url-env=DATABASE_URL_UNPOOLED --confirm-host=<direct-host>
```

Then the same command with `--apply`, then with `--verify`, and finally:

```bash
rm .env.hosted-setup.local
```

- `.env.hosted-setup.local` is git-ignored by the `.env.*` rule in `.gitignore` (checked with `git check-ignore -v .env.hosted-setup.local`) and excluded from uploads by `.vercelignore`. Use exactly this name. Do not pull into `.env.local`: that is your local development configuration.
- `node --env-file=<file>` puts the values in the process environment, so the connection string never appears on a command line, in shell history or in a process list. Do not `source` the file, `export` the value or `echo` it.
- The file holds every production variable in plain text. Delete it as soon as you have verified.

### If the variable comes back empty

Vercel does not hand back the value of a **Secret** variable to `vercel env run` or `vercel env pull`. The command then stops with "is not set" or "does not hold a Postgres connection string" and does nothing. Variables created by an integration are readable unless the connection was made with **Sensitive** enabled. In that case, copy the direct connection string from the Neon console straight into `.env.hosted-setup.local` in an editor (one line, `DATABASE_URL_UNPOOLED=<value>`, nothing on a command line), use the `node --env-file` form above, and delete the file afterwards.

## The app's own connection

The deployed app opens its pool from `DATABASE_URL` alone (`lib/db/client.ts`) and sets no TLS option of its own. Neon rejects connections without TLS, and the connection strings Neon issues carry `sslmode`; with the installed `pg` 8, `sslmode=require` means TLS with full certificate verification. So the app connects to Neon over verified TLS as long as `DATABASE_URL` is the string the integration injected. A hand-written `DATABASE_URL` without `sslmode=require` would be refused by Neon.

## Sources

Read on 2026-12-20.

- Vercel CLI, `vercel env run` and `vercel env pull`: https://vercel.com/docs/cli/env
- Vercel, Config and Secret environment variables: https://vercel.com/docs/environment-variables/sensitive-environment-variables
- Neon, Vercel-managed integration (injected variables): https://neon.com/docs/guides/vercel-managed-integration
- Neon, connection pooling (direct connections for migrations, `-pooler` host): https://neon.com/docs/connect/connection-pooling
- Neon, connect securely (TLS required, public CA): https://neon.com/docs/connect/connect-securely

Verified in those pages: `vercel env run -e production -- <command>` exists and writes no file, and `--` is required; `vercel env pull [file]` and `--environment=<name>`; Secret values are write-only; `DATABASE_URL` is pooled and `DATABASE_URL_UNPOOLED` is direct; Neon recommends direct connections for schema migrations; Neon requires TLS and its certificates come from a public CA.

Not verified, because this was prepared without touching Vercel or Neon: the commands above have not been run against a hosted database; `vercel env pull <file> --environment=production` is put together from two documented forms rather than copied from one example; whether this project's integration variables are readable or Secret; and that a pulled file parses with `node --env-file` (Node's parser accepts the quoted `KEY="value"` lines the CLI writes).
