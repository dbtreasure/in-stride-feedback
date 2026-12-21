// Server only. The evidence version rule: a stale AI result must not win.
//
// A report's evidence is what the attorney gave: the rating and, later, a
// comment. Each report carries an evidence version that increases whenever
// that evidence changes. A job that assesses a report reads the version
// before it reads the evidence, and its result is stored only if the version
// has not moved since. A result computed from older evidence is discarded;
// the reassessment written with the new evidence replaces it.
//
// Every kind of assessment result (tag proposals, feedback group proposals)
// uses the same read and conditional write:
//
//   const { evidenceVersion, evidence } = await readAssessmentEvidence(db, reportId);
//   ... ask the model ...
//   await storeIfEvidenceCurrent(db, { reportId, evidenceVersion }, (tx) =>
//     storeMyProposals(tx, { ..., evidenceVersion }),
//   );
//
// and the code that writes new evidence calls `enqueueReassessment` in the
// same transaction, having increased the version.
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { reports, tagProposals, type Job } from "@/lib/db/schema";
import { withdrawGroupProposal } from "@/lib/groups/store";
import { ASSESSMENT_JOB_KINDS } from "@/lib/jobs/kinds";
import { enqueueJob, type Tx } from "@/lib/jobs/runner";
import { getTriageCard } from "@/lib/triage/store";

async function reportForAssessment(db: Db | Tx, reportId: string) {
  const [report] = await db
    .select({ reference: reports.reference, evidenceVersion: reports.evidenceVersion })
    .from(reports)
    .where(eq(reports.id, reportId));
  return report;
}

/** The current evidence version, or null when the report no longer exists. */
export async function readEvidenceVersion(db: Db | Tx, reportId: string): Promise<number | null> {
  return (await reportForAssessment(db, reportId))?.evidenceVersion ?? null;
}

/** Read the version first. Share only the customer evidence both models need. */
export async function readAssessmentEvidence(db: Db, reportId: string) {
  const report = await reportForAssessment(db, reportId);
  const card = report && await getTriageCard(db, report.reference);
  if (!report || !card) throw new Error("The report of this job no longer exists.");

  return {
    evidenceVersion: report.evidenceVersion,
    evidence: {
      source: card.source,
      rating: card.rating,
      emailSubject: card.emailSubject,
      comment: card.comment,
      commentAuthorship: card.commentAuthorship,
      excerpt: card.excerpt.map(({ role, content }) => ({ role, content })),
    },
    reference: card.reference,
    firmName: card.firmName,
    trigger: card.trigger,
  };
}

/**
 * Stores an assessment result only if the report's evidence is still at the
 * version the result was computed from. Returns whether `store` ran; when it
 * did not, the result is stale (or the report is gone) and nothing changed.
 *
 * `store` gets the transaction the check was made in. The report is locked
 * for its length, so a comment arriving at that moment waits and then counts
 * as arriving after: its reassessment replaces what was stored.
 *
 * `store` must replace only what nobody has decided: approvals, edits,
 * dismissals and exclusions made by a staff member stay.
 */
export async function storeIfEvidenceCurrent(
  db: Db | Tx,
  read: { reportId: string; evidenceVersion: number },
  store: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [report] = await tx
      .select({ evidenceVersion: reports.evidenceVersion })
      .from(reports)
      .where(eq(reports.id, read.reportId))
      .for("update");
    if (report?.evidenceVersion !== read.evidenceVersion) return false;
    await store(tx);
    return true;
  });
}

/**
 * Writes the jobs that assess a report again on its current evidence. Call
 * it in the transaction that changed the evidence and increased the version.
 * It writes assessment jobs only: a receipt is queued once, when the report
 * is created, and never here.
 */
export async function enqueueReassessment(
  tx: Tx,
  input: { reportId: string; now?: Date },
): Promise<Job[]> {
  // Withdraw rating-only suggestions now, even if reassessment later fails.
  // The report lock serializes this with storeIfEvidenceCurrent.
  await tx.delete(tagProposals).where(
    and(eq(tagProposals.reportId, input.reportId), eq(tagProposals.status, "proposed")),
  );
  await withdrawGroupProposal(tx, input.reportId);
  const written: Job[] = [];
  for (const kind of ASSESSMENT_JOB_KINDS) {
    written.push(await enqueueJob(tx, { kind, reportId: input.reportId, now: input.now }));
  }
  return written;
}
