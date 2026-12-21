// Server only. The job that asks AI which feedback group a report belongs to.
import { eq } from "drizzle-orm";
import type { Grouper } from "@/lib/ai/grouper";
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
 * as a proposal only, with the evidence version the job carried.
 */
export function createProposeGroupHandler(getGrouper: () => Promise<Grouper>): JobHandler {
  return async ({ db, job }) => {
    if (job.reportId === null) throw new Error("A propose-group job needs a report.");
    const [report] = await db
      .select({ reference: reports.reference, source: reports.source })
      .from(reports)
      .where(eq(reports.id, job.reportId));
    const card = report ? await getTriageCard(db, report.reference) : null;
    if (!report || !card) throw new Error("The report of this job no longer exists.");

    const groups = await listGroupsForModel(db, job.reportId);
    const grouper = await getGrouper();
    const result = await grouper.proposeGroup({
      report: {
        reference: report.reference,
        source: report.source,
        firmName: card.firmName,
        rating: card.rating,
        comment: card.comment,
        commentAuthorship: card.commentAuthorship,
        excerpt: card.excerpt.map(({ role, content }) => ({ role, content })),
      },
      groups,
    });

    await storeGroupProposal(db, {
      reportId: job.reportId,
      jobId: job.id,
      evidenceVersion: job.payload.evidenceVersion ?? null,
      result,
    });
  };
}
