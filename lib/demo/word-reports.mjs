// The eleven fictional Word export reports of the grouping walkthrough, as
// raw reports: no tags, no group, nothing decided. Seeding them writes the
// same assessment jobs a submitted report gets, so their tags and groups come
// from the real job path (AI in live mode, the scripted fake in fake provider
// mode) and from staff approval. Everything here is invented.
//
// No receipt is queued: these attorneys submitted nothing, and every receipt
// goes to the one test inbox.
//
// Plain JavaScript so the database scripts can load it without a build step
// (types in word-reports.d.mts).
import { demoAttorneys } from "./data.mjs";

/** The assessment job kinds, as lib/jobs/kinds.ts names them. A test holds the two in step. */
const REPORT_JOB_KINDS = ["propose_tags", "propose_group"];

const attorneyId = (n) => `a1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const report = (n, attorney, rating, comment) => ({
  reference: `ESQ-W0RD${String(n).padStart(4, "0")}`,
  submissionKey: `seed-word-report-${String(n).padStart(2, "0")}`,
  attorneyId: attorneyId(attorney),
  rating,
  comment,
});

/**
 * Nine reports of lost heading styles from eight firms (Bell & Reed sent two)
 * and two of a download that never arrives from two firms. Which report
 * belongs with which is for the job and a triager to decide, not this file.
 */
export const WORD_REPORTS = [
  report(1, 2, "not_good", "My headings all came through as body text."),
  report(2, 3, "not_good", "Same issue on another brief. Word lost every heading style."),
  report(3, 4, "not_good", "The outline disappeared when I opened the downloaded file."),
  report(4, 5, "fine", "Heading 2 looks like plain text after export."),
  report(5, 6, "not_good", "All section titles lost their styles."),
  report(6, 7, "not_good", "The Word navigation pane is empty."),
  report(7, 8, "not_good", "The document downloaded, but none of the headings survived."),
  report(8, 9, "not_good", "Every heading has the Normal style."),
  report(9, 10, "fine", "I had to reapply the heading styles in Word."),
  report(10, 11, "terrible", "The export spins forever. I never get the file."),
  report(11, 12, "terrible", "I clicked Export twice. The download never starts."),
];

/**
 * Inserts the eleven reports raw, each with its pending background jobs, as
 * feedback-form reports whose comment the attorney wrote. Safe to repeat: a
 * report already there is left as it is and gets no second job.
 *
 * @param {{ query: (text: string, values?: unknown[]) => Promise<{ rows: { id: string }[] }> }} client
 *   A pg client or pool. Pass a client inside a transaction to seed atomically.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {Promise<{ inserted: number }>}
 */
export async function seedWordReports(client, env) {
  const firmOf = new Map(demoAttorneys(env).map((attorney) => [attorney.id, attorney.firmId]));
  const now = Date.now();
  let inserted = 0;
  for (const [index, item] of WORD_REPORTS.entries()) {
    // One second apart, oldest first, so the reports list in a steady order.
    const at = new Date(now - (WORD_REPORTS.length - index) * 1000);
    const { rows } = await client.query(
      `insert into reports
         (reference, submission_key, source, attorney_id, firm_id, rating,
          comment, comment_source, commented_at, created_at, updated_at)
       values ($1, $2, 'form', $3, $4, $5, $6, 'written', $7, $7, $7)
       on conflict do nothing
       returning id`,
      [
        item.reference,
        item.submissionKey,
        item.attorneyId,
        firmOf.get(item.attorneyId),
        item.rating,
        item.comment,
        at,
      ],
    );
    if (rows.length === 0) continue;
    inserted += 1;
    for (const kind of REPORT_JOB_KINDS) {
      await client.query(`insert into jobs (kind, report_id) values ($1, $2)`, [kind, rows[0].id]);
    }
  }
  return { inserted };
}
