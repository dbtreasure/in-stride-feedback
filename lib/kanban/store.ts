// Server only. The Kanban: work items and where they stand. For staff only:
// the caller checks the role first, and says which role is looking, because a
// placement the product owner has not confirmed is shown to nobody else.
import { eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import {
  attorneys,
  feedbackGroups,
  firms,
  reportGroupings,
  reports,
  tasks,
  workItemPlacements,
  workItemRankings,
  type PlacementLane,
  type WorkItemPlacement,
} from "@/lib/db/schema";
import { listApprovedGroups, listStandAloneReports } from "@/lib/groups/store";
import type { GroupCounts } from "@/lib/groups/view";
import type { Tx } from "@/lib/jobs/runner";
import { isLinked, linearLinks } from "@/lib/linear/links";
import type { TriageCardView } from "@/lib/triage/card-view";
import { escalatedReferences, internalUpvoteTallies } from "@/lib/triage/internal";
import { getTriageCard } from "@/lib/triage/store";
import {
  groupKey,
  parseWorkItemKey,
  reportKey,
  standAloneFullTitle,
  standAloneTitle,
  type BoardLane,
  type BoardViewer,
  type DeliveryLane,
  type OwnerLane,
  type WorkItem,
} from "./view";

/** Lanes that delivery status owns: the board cannot move an item out of them. */
const DELIVERY_OWNED: readonly PlacementLane[] = ["in_progress", "completed"];

type Standing = Pick<WorkItem, "lane" | "draft" | "savedLane" | "locked">;

/** Where an item stands for this viewer. Only the product owner is shown a draft. */
function standing(placement: WorkItemPlacement | undefined, viewer: BoardViewer): Standing {
  const savedLane: BoardLane = placement?.savedLane ?? "needs_decision";
  const draftLane = viewer === "product_owner" ? (placement?.draftLane ?? null) : null;
  return {
    lane: draftLane ?? savedLane,
    draft: draftLane !== null,
    savedLane,
    locked: placement?.savedLane != null && DELIVERY_OWNED.includes(placement.savedLane),
  };
}

/**
 * Every work item as this viewer sees it: each approved feedback group that
 * has a report in it, then each report that stands alone, oldest first.
 *
 * Reports, distinct firms and revenue are the group counts' own
 * (lib/groups/store.ts): a firm once however many reports it has, its revenue
 * once. Internal upvotes are read separately and never enter those counts.
 * An item is urgent when any of its reports is escalated.
 *
 * This is the read the Reach and Revenue previews and the Linear handoff
 * build on: counts, revenue, tallies, the current lane and whether it is a
 * draft.
 */
export async function listWorkItems(db: Db, viewer: BoardViewer): Promise<WorkItem[]> {
  const [groups, alone, rankings, placements] = await Promise.all([
    listApprovedGroups(db),
    listStandAloneReports(db),
    db
      .select({ ranking: workItemRankings, reference: reports.reference })
      .from(workItemRankings)
      .leftJoin(reports, eq(reports.id, workItemRankings.reportId)),
    db
      .select({ placement: workItemPlacements, reference: reports.reference })
      .from(workItemPlacements)
      .leftJoin(reports, eq(reports.id, workItemPlacements.reportId)),
  ]);
  const references = [
    ...groups.flatMap((group) => group.references),
    ...alone.map((report) => report.reference),
  ];
  const [details, tallies, escalated, links] = await Promise.all([
    references.length === 0
      ? []
      : db
          .select({
            reference: reports.reference,
            comment: reports.comment,
            firmName: firms.name,
            customerName: attorneys.name,
            taskTitle: tasks.title,
          })
          .from(reports)
          .leftJoin(firms, eq(firms.id, reports.firmId))
          .leftJoin(attorneys, eq(attorneys.id, reports.attorneyId))
          .leftJoin(tasks, eq(tasks.id, reports.taskId))
          .where(inArray(reports.reference, references)),
    internalUpvoteTallies(db, references),
    escalatedReferences(db, references),
    linearLinks(db, viewer),
  ]);
  const detailOf = new Map(details.map((detail) => [detail.reference, detail]));
  const placementOf = new Map(
    placements.map(({ placement, reference }) => [
      placement.groupId !== null ? groupKey(placement.groupId) : reportKey(reference ?? ""),
      placement,
    ]),
  );
  const rankingOf = new Map(
    rankings.map(({ ranking, reference }) => [
      ranking.groupId !== null ? groupKey(ranking.groupId) : reportKey(reference ?? ""),
      { profile: ranking.profile, position: ranking.position },
    ]),
  );

  const item = (
    key: string,
    kind: WorkItem["kind"],
    groupId: string | null,
    title: string,
    fullTitle: string,
    own: readonly string[],
    counts: GroupCounts,
  ): WorkItem => ({
    key,
    kind,
    groupId,
    title,
    fullTitle,
    reports: own.map((reference) => ({
      reference,
      firmName: detailOf.get(reference)?.firmName ?? null,
      customerName: detailOf.get(reference)?.customerName ?? null,
      urgent: escalated.has(reference),
    })),
    counts,
    internalUpvotes: own.reduce((sum, reference) => sum + (tallies.get(reference) ?? 0), 0),
    urgent: own.some((reference) => escalated.has(reference)),
    ...standing(placementOf.get(key), viewer),
    // Once linked, Linear owns the lane: the board cannot move the item.
    ...(links.has(key) ? { locked: true } : {}),
    linear: links.get(key) ?? null,
    ranking: rankingOf.get(key) ?? null,
  });

  return [
    ...groups
      .filter((group) => group.references.length > 0)
      .map((group) =>
        item(groupKey(group.id), "group", group.id, group.title, group.title, group.references, group.counts),
      ),
    ...alone.map((report) => {
      const words = {
        reference: report.reference,
        taskTitle: detailOf.get(report.reference)?.taskTitle ?? null,
        comment: detailOf.get(report.reference)?.comment ?? null,
      };
      return item(
        reportKey(report.reference),
        "report",
        null,
        standAloneTitle(words),
        standAloneFullTitle(words),
        [report.reference],
        report.counts,
      );
    }),
  ];
}

/** The placement's owner column for a work item key, or null when the key names no work item. */
export async function ownerOf(
  tx: Tx,
  key: string,
): Promise<{ groupId: string; reportId: null } | { groupId: null; reportId: string } | null> {
  const ref = parseWorkItemKey(key);
  if (ref === null) return null;
  if (ref.kind === "group") {
    const [group] = await tx
      .select({ id: feedbackGroups.id, status: feedbackGroups.status })
      .from(feedbackGroups)
      .where(eq(feedbackGroups.id, ref.groupId));
    return group?.status === "approved" ? { groupId: group.id, reportId: null } : null;
  }
  // Only a report a staff member decided stands alone is a work item.
  const [alone] = await tx
    .select({ id: reports.id, groupId: reportGroupings.groupId })
    .from(reports)
    .innerJoin(reportGroupings, eq(reportGroupings.reportId, reports.id))
    .where(eq(reports.reference, ref.reference));
  return alone && alone.groupId === null ? { groupId: null, reportId: alone.id } : null;
}

export async function placementFor(
  tx: Tx,
  owner: { groupId: string | null; reportId: string | null },
): Promise<WorkItemPlacement | undefined> {
  const [row] = await tx
    .select()
    .from(workItemPlacements)
    .where(
      owner.groupId !== null
        ? eq(workItemPlacements.groupId, owner.groupId)
        : eq(workItemPlacements.reportId, owner.reportId ?? ""),
    )
    .for("update");
  return row;
}

/** Ends the place a prioritization profile gave a work item: it is the owner's own placement now. */
async function forgetRanking(
  tx: Tx,
  owner: { groupId: string; reportId: null } | { groupId: null; reportId: string },
): Promise<void> {
  await tx
    .delete(workItemRankings)
    .where(
      owner.groupId !== null
        ? eq(workItemRankings.groupId, owner.groupId)
        : eq(workItemRankings.reportId, owner.reportId),
    );
}

export type PlaceWorkItemResult =
  | { status: "ok" }
  /** The key names no work item: no approved group, no report that stands alone. */
  | { status: "not_found" }
  /** Delivery status owns the item's lane; the board cannot move it. */
  | { status: "locked" };

/**
 * The product owner places a work item. The caller has checked that the
 * persona is the product owner.
 *
 * Not now is a hold and is saved at once, for every staff member to see; so
 * is returning the item to Needs decision. Backlog and To do are staged as a
 * draft: the confirmed lane stays as it was, and only the product owner is
 * shown the draft until it is confirmed (`confirmDraftPlacements`).
 */
export async function placeWorkItem(
  db: Db,
  input: { key: string; lane: OwnerLane; personaId: string },
): Promise<PlaceWorkItemResult> {
  return db.transaction(async (tx) => {
    const owner = await ownerOf(tx, input.key);
    if (owner === null) return { status: "not_found" };
    const existing = await placementFor(tx, owner);
    if (
      (existing?.savedLane != null && DELIVERY_OWNED.includes(existing.savedLane)) ||
      (await isLinked(tx, owner))
    ) {
      return { status: "locked" };
    }
    // A move saved at once (a hold, or a return to Needs decision) is the owner's own from
    // here on, so the place a prioritization profile gave the item ends. A draft changes
    // nothing that is saved: the ranking stays until the draft is confirmed.
    if (input.lane === "needs_decision" || input.lane === "not_now") await forgetRanking(tx, owner);

    if (input.lane === "needs_decision") {
      if (existing) await tx.delete(workItemPlacements).where(eq(workItemPlacements.id, existing.id));
      return { status: "ok" };
    }
    const lanes =
      input.lane === "not_now"
        ? { savedLane: "not_now" as const, draftLane: null }
        : { savedLane: existing?.savedLane ?? null, draftLane: input.lane };
    if (existing) {
      await tx
        .update(workItemPlacements)
        .set({ ...lanes, placedBy: input.personaId, updatedAt: sql`now()` })
        .where(eq(workItemPlacements.id, existing.id));
    } else {
      await tx.insert(workItemPlacements).values({ ...owner, ...lanes, placedBy: input.personaId });
    }
    return { status: "ok" };
  });
}

/**
 * Confirms the product owner's draft placements of the given work items: each
 * draft lane becomes the confirmed lane every staff member sees. A key with
 * no draft is left as it is. Returns how many were confirmed.
 *
 * Nothing on the board calls this yet: confirming is the Review changes step
 * (tickets 11 and 12).
 */
export async function confirmDraftPlacements(db: Db, keys: readonly string[]): Promise<number> {
  return db.transaction(async (tx) => {
    let confirmed = 0;
    for (const key of new Set(keys)) {
      const owner = await ownerOf(tx, key);
      const existing = owner ? await placementFor(tx, owner) : undefined;
      if (!owner || !existing || existing.draftLane === null) continue;
      // A confirmed move by hand replaces whatever place a prioritization profile gave the item.
      await forgetRanking(tx, owner);
      await tx
        .update(workItemPlacements)
        .set({ savedLane: existing.draftLane, draftLane: null, updatedAt: sql`now()` })
        .where(eq(workItemPlacements.id, existing.id));
      confirmed += 1;
    }
    return confirmed;
  });
}

/**
 * Drops every draft placement: each work item is back in its confirmed lane,
 * or in Needs decision if it had none. Returns how many drafts were dropped.
 */
export async function discardDraftPlacements(db: Db): Promise<number> {
  return db.transaction(async (tx) => {
    const drafts = await tx
      .select({ id: workItemPlacements.id, savedLane: workItemPlacements.savedLane })
      .from(workItemPlacements)
      .where(isNotNull(workItemPlacements.draftLane))
      .for("update");
    const unsaved = drafts.filter((draft) => draft.savedLane === null).map((draft) => draft.id);
    const saved = drafts.filter((draft) => draft.savedLane !== null).map((draft) => draft.id);
    if (unsaved.length > 0) {
      await tx.delete(workItemPlacements).where(inArray(workItemPlacements.id, unsaved));
    }
    if (saved.length > 0) {
      await tx
        .update(workItemPlacements)
        .set({ draftLane: null, updatedAt: sql`now()` })
        .where(inArray(workItemPlacements.id, saved));
    }
    return drafts.length;
  });
}

export type SetDeliveryLaneResult =
  | { status: "ok" }
  | { status: "not_found" }
  /** The product owner never placed the item, so delivery has nothing to follow. */
  | { status: "not_placed" };

/**
 * Sets a placed work item's confirmed lane from its delivery status and drops
 * any draft. This is how Planned, In progress and Completed are driven once a
 * work item is linked to a Linear issue (ticket 12): that code maps the
 * issue's status to a lane and calls this. Nothing on the board calls it.
 */
export async function setDeliveryLane(
  db: Db,
  input: { key: string; lane: DeliveryLane },
): Promise<SetDeliveryLaneResult> {
  return db.transaction(async (tx) => {
    const owner = await ownerOf(tx, input.key);
    if (owner === null) return { status: "not_found" };
    const existing = await placementFor(tx, owner);
    if (!existing) return { status: "not_placed" };
    await tx
      .update(workItemPlacements)
      .set({ savedLane: input.lane, draftLane: null, updatedAt: sql`now()` })
      .where(eq(workItemPlacements.id, existing.id));
    return { status: "ok" };
  });
}

/** A report opened from the board: its work item as the viewer sees it, and its triage card. */
export type BoardReport = { item: WorkItem; card: TriageCardView };

/**
 * The report with this reference, if it belongs to a work item on the board,
 * with everything its triage card shows: the escalation's reason and
 * requester included, exactly as on the report itself.
 */
export async function getBoardReport(
  db: Db,
  viewer: BoardViewer,
  reference: string,
): Promise<BoardReport | null> {
  const items = await listWorkItems(db, viewer);
  const item = items.find((candidate) =>
    candidate.reports.some((report) => report.reference === reference),
  );
  if (!item) return null;
  const card = await getTriageCard(db, reference);
  return card ? { item, card } : null;
}
