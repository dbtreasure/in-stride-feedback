// Server only. The job that asks AI which feedback group a report belongs to.
import { eq } from "drizzle-orm";
import type { Grouper } from "@/lib/ai/grouper";
import { readEvidenceVersion, storeIfEvidenceCurrent } from "@/lib/assessment/evidence";
import { reports } from "@/lib/db/schema";
import type { JobHandler } from "@/lib/jobs/runner";
import { getTriageCard } from "@/lib/triage/store";
import { listGroupsForModel, storeGroupProposal } from "./store";

/**
 * Builds the handler for the propose-group job. The grouping model is fetched
 * per attempt, so a provider that is refused or not configured fails the
 * attempt (and is retried) instead of stopping the runner.
 *
 * The model is shown the report's current evidence, the same as its triage
 * card shows, and every existing group with its reports. Its answer is stored
 * as a proposal only, with the evidence version the job read, and only if
 * that version is still current: an answer about evidence a comment has since
 * added to is discarded, and the reassessment written with the comment
 * replaces it. The job's payload records the version read and whether the
 * answer was discarded.
 */
export function createProposeGroupHandler(getGrouper: () => Promise<Grouper>): JobHandler {
  return async ({ db, job }) => {
    if (job.reportId === null) throw new Error("A propose-group job needs a report.");
    const reportId = job.reportId;
    // Read before the evidence, so the evidence is never older than the version.
    const evidenceVersion = await readEvidenceVersion(db, reportId);
    const [report] = await db
      .select({ reference: reports.reference, source: reports.source })
      .from(reports)
      .where(eq(reports.id, reportId));
    const card = report ? await getTriageCard(db, report.reference) : null;
    if (evidenceVersion === null || !report || !card) {
      throw new Error("The report of this job no longer exists.");
    }

    const groups = await listGroupsForModel(db, reportId);
    const grouper = await getGrouper();
    const result = await grouper.proposeGroup({
      report: {
        reference: report.reference,
        source: report.source,
        firmName: card.firmName,
        rating: card.rating,
        emailSubject: card.emailSubject,
        comment: card.comment,
        commentAuthorship: card.commentAuthorship,
        excerpt: card.excerpt.map(({ role, content }) => ({ role, content })),
      },
      groups,
    });

    const stored = await storeIfEvidenceCurrent(db, { reportId, evidenceVersion }, async (tx) => {
      await storeGroupProposal(tx, { reportId, jobId: job.id, evidenceVersion, result });
    });
    return { payload: { evidenceVersion, discarded: !stored } };
  };
}
