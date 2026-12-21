// Server only. Which work items are linked to a Linear issue. Kept apart from
// the handoff itself so the board can read links without depending on it.
import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { linearDrafts, linearReportLinks, reportGroupings, reports } from "@/lib/db/schema";
import type { Tx } from "@/lib/jobs/runner";
import { groupKey, reportKey, type BoardViewer, type LinearLink } from "@/lib/kanban/view";

/** Linked drafts remain the single source of truth for original and inherited links alike. */
export async function linearLinks(db: Db, _viewer: BoardViewer): Promise<Map<string, LinearLink>> {
  const [rows, inherited, members] = await Promise.all([
    db.select({ draft: linearDrafts, reference: reports.reference })
      .from(linearDrafts)
      .leftJoin(reports, eq(reports.id, linearDrafts.reportId))
      .where(eq(linearDrafts.status, "linked"))
      .orderBy(asc(linearDrafts.linkedAt), asc(linearDrafts.id)),
    db.select({ draftId: linearReportLinks.draftId, reference: reports.reference })
      .from(linearReportLinks).innerJoin(reports, eq(reports.id, linearReportLinks.reportId)),
    db.select({ groupId: reportGroupings.groupId, reference: reports.reference })
      .from(reportGroupings).innerJoin(reports, eq(reports.id, reportGroupings.reportId)),
  ]);
  const links = new Map<string, LinearLink>();
  const inheritedByDraft = new Map<string, string[]>();
  for (const { draftId, reference } of inherited) {
    const references = inheritedByDraft.get(draftId) ?? [];
    references.push(reference);
    inheritedByDraft.set(draftId, references);
  }
  for (const { draft, reference } of rows) {
    if (draft.issueIdentifier === null || draft.issueUrl === null) continue;
    const key = draft.groupId !== null ? groupKey(draft.groupId) : reference ? reportKey(reference) : null;
    if (key === null) continue;
    const link = {
      identifier: draft.issueIdentifier,
      url: draft.issueUrl,
      stateName: draft.issueStateName,
      title: draft.title,
      priority: draft.priority,
      unapplied:
        draft.unappliedTitle !== null
          ? { title: draft.unappliedTitle, priority: draft.unappliedPriority ?? draft.priority }
          : null,
    };
    links.set(key, link);
    for (const ref of inheritedByDraft.get(draft.id) ?? []) links.set(reportKey(ref), link);
  }
  // A group can follow a member's issue without owning the original draft.
  for (const { groupId, reference } of members) {
    const link = links.get(reportKey(reference));
    if (groupId && link && !links.has(groupKey(groupId))) links.set(groupKey(groupId), link);
  }
  // The original members may predate the link. A split makes their link permanent.
  for (const { groupId, reference } of members) {
    const link = groupId && links.get(groupKey(groupId));
    if (link) links.set(reportKey(reference), link);
  }
  return links;
}

/** A draft can belong to this group, to a member, or to an issue inherited by a member. */
export function groupDraftCondition(db: Db | Tx, groupId: string) {
  const members = db.select({ id: reportGroupings.reportId }).from(reportGroupings)
    .where(eq(reportGroupings.groupId, groupId));
  return or(
    eq(linearDrafts.groupId, groupId),
    inArray(linearDrafts.reportId, members),
    inArray(linearDrafts.id, db.select({ id: linearReportLinks.draftId }).from(linearReportLinks)
      .where(inArray(linearReportLinks.reportId, members))),
  );
}

/** Whether the work item with this owner is linked to a Linear issue. */
export async function isLinked(
  db: Db | Tx,
  owner: { groupId: string | null; reportId: string | null },
): Promise<boolean> {
  const { groupId, reportId } = owner;
  if (!groupId && !reportId) return false;
  const [row] = await db
    .select({ id: linearDrafts.id })
    .from(linearDrafts)
    .where(and(
      eq(linearDrafts.status, "linked"),
      groupId ? groupDraftCondition(db, groupId) : or(
        eq(linearDrafts.reportId, reportId!),
        inArray(linearDrafts.id, db.select({ id: linearReportLinks.draftId })
          .from(linearReportLinks).where(eq(linearReportLinks.reportId, reportId!))),
        inArray(linearDrafts.groupId, db.select({ id: reportGroupings.groupId })
          .from(reportGroupings).where(eq(reportGroupings.reportId, reportId!))),
      ),
    )).limit(1);
  return row !== undefined;
}
