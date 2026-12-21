import { test as base } from "@playwright/test";
import pg from "pg";
import { WORD_REPORTS, seedWordReports } from "../../lib/demo/word-reports.mjs";
import { queryDatabase } from "./app";
import { e2eDatabaseUrl } from "./env.mjs";

type ExtraReport = { reference: string; attorney: number; firm: number; comment: string };
type Restore = () => Promise<void>;

const id = (prefix: string, n: number) => `${prefix}1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Remember only the rows this call changed. A later archive has its own timestamp. */
async function archive(references?: string[]): Promise<Restore> {
  const rows = await queryDatabase<{ id: string; stamp: string }>(
    `update reports set archived_at = statement_timestamp()
      where archived_at is null and ($1::text[] is null or reference = any($1))
      returning id, archived_at::text as stamp`,
    [references ?? null],
  );
  return async () => {
    if (!rows.length) return;
    await queryDatabase("update reports set archived_at = null where id = any($1) and archived_at = $2", [
      rows.map((row) => row.id),
      rows[0]!.stamp,
    ]);
  };
}

/** The app uses separate connections, so commit the seed and remove just its rows on teardown. */
async function seed(extra: ExtraReport[]): Promise<Restore> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    await client.query("begin");
    const previous = await client.query<{ id: string }>("select id from feedback_groups");
    const { inserted } = await seedWordReports(client, {});
    if (inserted !== WORD_REPORTS.length) throw new Error("The Word report seed is already in use");
    for (const report of extra) {
      await client.query(
        `insert into reports
           (reference, submission_key, source, attorney_id, firm_id, rating,
            comment, comment_source, commented_at)
         values ($1, $2, 'form', $3, $4, 'terrible', $5, 'accepted', now())`,
        [report.reference, `e2e-${report.reference}`, id("a", report.attorney), id("f", report.firm), report.comment],
      );
    }
    const refs = [...WORD_REPORTS, ...extra].map((report) => report.reference);
    const own = await client.query<{ id: string }>("select id from reports where reference = any($1)", [refs]);
    await client.query("commit");
    const ids = own.rows.map((row) => row.id);
    return async () => {
      // Cascades remove only the fixture's jobs, placements, drafts and discussion.
      await queryDatabase(
        `delete from feedback_groups where id <> all($1) and id in (
           select group_id from report_groupings where report_id = any($2)
           union select group_id from group_proposals where report_id = any($2)
         )`,
        [previous.rows.map((row) => row.id), ids],
      );
      await queryDatabase("delete from reports where id = any($1)", [ids]);
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    await client.end();
  }
}

export const test = base.extend<{
  seedRawWordReports: (extra?: ExtraReport[]) => Promise<void>;
  archiveReports: (references?: string[]) => Promise<Restore>;
}>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring even with no fixture dependencies.
  seedRawWordReports: async ({}, use) => {
    let cleanup: Restore | undefined;
    try {
      await use(async (extra = []) => {
        cleanup = await seed(extra);
      });
    } finally {
      await cleanup?.();
    }
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring even with no fixture dependencies.
  archiveReports: async ({}, use) => {
    const restores: Restore[] = [];
    try {
      await use(async (references) => {
        const restore = await archive(references);
        restores.push(restore);
        return restore;
      });
    } finally {
      for (const restore of restores.reverse()) await restore();
    }
  },
});
