// Migrates and seeds a NEW, EMPTY hosted Postgres database:
// `npm run db:hosted:setup -- --confirm-host=<hostname>`. A dry run unless
// --apply is given. Operator steps: docs/hosted-db-setup.md.
//
// Run by hand only. No build, install or deployment step calls this. It
// reads no env file: the connection string must already be in the
// environment of this process, under the name --url-env gives.
import { main } from "./hosted-db-setup-core.mjs";

process.exitCode = await main(process.argv.slice(2), process.env, {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
