// Server only. Which work items are linked to a Linear issue. Kept apart from
// the handoff itself so the board can read links without depending on it.
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { linearDrafts, reports } from "@/lib/db/schema";
import type { Tx } from "@/lib/jobs/runner";
import { groupKey, reportKey, type BoardViewer, type LinearLink } from "@/lib/kanban/view";

/**
 * The Linear issue of every linked work item, by work item key. Only drafts
 * Linear returned an issue for are here: a draft or a failed attempt is no link.
 */
export async function linearLinks(db: Db, viewer: BoardViewer): Promise<Map<string, LinearLink>> {
  const rows = await db
    .select({ draft: linearDrafts, reference: reports.reference })
    .from(linearDrafts)
    .leftJoin(reports, eq(reports.id, linearDrafts.reportId))
    .where(eq(linearDrafts.status, "linked"));
  const links = new Map<string, LinearLink>();
  for (const { draft, reference } of rows) {
    if (draft.issueIdentifier === null || draft.issueUrl === null) continue;
    const key = draft.groupId !== null ? groupKey(draft.groupId) : reference ? reportKey(reference) : null;
    if (key === null) continue;
    links.set(key, {
      identifier: draft.issueIdentifier,
      url: draft.issueUrl,
      stateName: draft.issueStateName,
      // Once linked these columns hold what Linear returned, not the draft.
      title: draft.title,
      priority: draft.priority,
      unapplied:
        viewer === "product_owner" && draft.unappliedTitle !== null
          ? { title: draft.unappliedTitle, priority: draft.unappliedPriority ?? draft.priority }
          : null,
    });
  }
  return links;
}

/** Whether the work item with this owner is linked to a Linear issue. */
export async function isLinked(
  db: Db | Tx,
  owner: { groupId: string | null; reportId: string | null },
): Promise<boolean> {
  const [row] = await db
    .select({ id: linearDrafts.id })
    .from(linearDrafts)
    .where(
      and(
        eq(linearDrafts.status, "linked"),
        owner.groupId !== null
          ? eq(linearDrafts.groupId, owner.groupId)
          : eq(linearDrafts.reportId, owner.reportId ?? ""),
      ),
    );
  return row !== undefined;
}
