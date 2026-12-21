// Server only. The job that asks AI which tags fit a report.
import { and, eq } from "drizzle-orm";
import type { Tagger } from "@/lib/ai/tagger";
import { readEvidenceVersion, storeIfEvidenceCurrent } from "@/lib/assessment/evidence";
import { reports } from "@/lib/db/schema";
import type { JobHandler } from "@/lib/jobs/runner";
import { getTriageCard } from "@/lib/triage/store";
import { listTags, storeTagProposals } from "./store";

/**
 * Builds the handler for the propose-tags job. The tagging model is fetched
 * per attempt, so a provider that is refused or not configured fails the
 * attempt (and is retried) instead of stopping the runner.
 *
 * The model is shown the report's current evidence, the same as its triage
 * card shows, and the seeded tag list. Its answer is stored as proposals
 * only, with the evidence version the job read, and only if that version is
 * still current: an answer about evidence a comment has since added to is
 * discarded, and the reassessment written with the comment replaces it. The
 * job's payload records the version read and whether the answer was discarded.
 */
export function createProposeTagsHandler(getTagger: () => Promise<Tagger>): JobHandler {
  return async ({ db, job }) => {
    if (job.reportId === null) throw new Error("A propose-tags job needs a report.");
    const reportId = job.reportId;
    // Read before the evidence, so the evidence is never older than the version.
    const evidenceVersion = await readEvidenceVersion(db, reportId);
    const [report] = await db
      .select({ reference: reports.reference, source: reports.source })
      .from(reports)
      .where(eq(reports.id, reportId));
    const card = report ? await getTriageCard(db, report.reference) : null;
    if (evidenceVersion === null || !report || !card) throw new Error("The report of this job no longer exists.");

    const catalog = await listTags(db);
    const tagger = await getTagger();
    const result = await tagger.proposeTags({
      source: report.source,
      rating: card.rating,
      emailSubject: card.emailSubject,
      comment: card.comment,
      commentAuthorship: card.commentAuthorship,
      trigger: card.trigger,
      excerpt: card.excerpt.map(({ role, content }) => ({ role, content })),
      tags: catalog.map(({ id, label, description }) => ({ id, label, description })),
    });

    const stored = await storeIfEvidenceCurrent(db, { reportId, evidenceVersion }, async (tx) => {
      // AI can raise a flag. Only staff can clear it.
      if (result.potentialUrgency) {
        await tx.update(reports).set({ potentialUrgency: true })
          .where(and(eq(reports.id, reportId), eq(reports.urgencyReviewed, false)));
      }
      await storeTagProposals(tx, { reportId, jobId: job.id, evidenceVersion, proposals: result.tags });
    });
    return { payload: { evidenceVersion, discarded: !stored } };
  };
}
