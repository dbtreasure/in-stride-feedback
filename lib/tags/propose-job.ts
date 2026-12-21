// Server only. The job that asks AI which tags fit a report.
import { eq } from "drizzle-orm";
import type { Tagger } from "@/lib/ai/tagger";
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
 * only, with the evidence version the job carried.
 */
export function createProposeTagsHandler(getTagger: () => Promise<Tagger>): JobHandler {
  return async ({ db, job }) => {
    if (job.reportId === null) throw new Error("A propose-tags job needs a report.");
    const [report] = await db
      .select({ reference: reports.reference, source: reports.source })
      .from(reports)
      .where(eq(reports.id, job.reportId));
    const card = report ? await getTriageCard(db, report.reference) : null;
    if (!report || !card) throw new Error("The report of this job no longer exists.");

    const catalog = await listTags(db);
    const tagger = await getTagger();
    const result = await tagger.proposeTags({
      source: report.source,
      rating: card.rating,
      comment: card.comment,
      commentAuthorship: card.commentAuthorship,
      trigger: card.trigger,
      excerpt: card.excerpt.map(({ role, content }) => ({ role, content })),
      tags: catalog.map(({ id, label, description }) => ({ id, label, description })),
    });

    await storeTagProposals(db, {
      reportId: job.reportId,
      jobId: job.id,
      evidenceVersion: job.payload.evidenceVersion ?? null,
      proposals: result.tags,
    });
  };
}
