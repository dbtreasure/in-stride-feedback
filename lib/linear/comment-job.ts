import { and, eq, isNull, sql } from "drizzle-orm";
import { linearDrafts, linearReportLinks, reports } from "@/lib/db/schema";
import type { JobHandler } from "@/lib/jobs/runner";
import type { LinearPort } from "./port";

/** A split keeps this link. The issue still needs the reference after a split. */
export function createReportCommentHandler(getLinear: () => Promise<LinearPort>): JobHandler {
  return async ({ db, job }) => {
    const { linkId } = job.payload;
    if (typeof linkId !== "string" || !job.reportId) throw new Error("Missing report link.");
    const [comment] = await db
      .select({ id: linearReportLinks.id, issueId: linearDrafts.id, reference: reports.reference })
      .from(linearReportLinks)
      .innerJoin(linearDrafts, eq(linearReportLinks.draftId, linearDrafts.id))
      .innerJoin(reports, eq(linearReportLinks.reportId, reports.id))
      .where(and(
        eq(linearReportLinks.id, linkId),
        eq(linearReportLinks.reportId, job.reportId),
        eq(linearDrafts.status, "linked"),
        eq(linearReportLinks.needsComment, true),
        isNull(linearReportLinks.commentedAt),
      ));
    if (!comment) return;
    await (await getLinear()).ensureReportComment(comment);
    await db.update(linearReportLinks).set({ commentedAt: sql`now()` }).where(eq(linearReportLinks.id, linkId));
  };
}
