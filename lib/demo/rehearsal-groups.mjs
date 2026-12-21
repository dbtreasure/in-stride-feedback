// REHEARSAL ONLY. Writes the eleven Word reports already sorted into two
// approved feedback groups, with no AI run and no staff decision behind
// them, so a walkthrough can be rehearsed when the real job path is not
// available. Every group it writes is marked `rehearsal` and is labelled as
// rehearsal data wherever the app shows it.
//
// This is never proof that the app or the model groups anything: no test,
// browser check or live check may use it as evidence. The raw seed
// (word-reports.mjs) is the one that goes through the real job path.
import { WORD_REPORTS, seedWordReports } from "./word-reports.mjs";

export const REHEARSAL_GROUPS = [
  {
    title: "Word headings became body text (rehearsal)",
    references: WORD_REPORTS.slice(0, 9).map((report) => report.reference),
  },
  {
    title: "Word download never arrives (rehearsal)",
    references: WORD_REPORTS.slice(9).map((report) => report.reference),
  },
];

/**
 * @param {{ query: (text: string, values?: unknown[]) => Promise<{ rows: { id: string }[] }> }} client
 *   A pg client or pool. Pass a client inside a transaction to seed atomically.
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export async function seedRehearsalGroups(client, env) {
  await seedWordReports(client, env);
  for (const group of REHEARSAL_GROUPS) {
    const { rows } = await client.query(
      `insert into feedback_groups (title, status, rehearsal, approved_by, approved_at)
       values ($1, 'approved', true, 'triager', now())
       on conflict (title) do update set rehearsal = true
       returning id`,
      [group.title],
    );
    // A report a staff member has already placed is left where they put it.
    await client.query(
      `insert into report_groupings (report_id, group_id, origin, decided_by)
       select id, $1, 'manual', 'triager' from reports where reference = any($2)
       on conflict (report_id) do nothing`,
      [rows[0].id, group.references],
    );
  }
}
