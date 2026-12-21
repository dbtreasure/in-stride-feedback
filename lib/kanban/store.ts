// Server only. The Kanban: work items and where they stand. For staff only:
// the caller checks the role first. Both staff roles see and do the same; the
// role only says whose own vote is marked.
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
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
import { listApprovedGroups } from "@/lib/groups/store";
import type { GroupCounts } from "@/lib/groups/view";
import type { Tx } from "@/lib/jobs/runner";
import { isLinked, linearLinks } from "@/lib/linear/links";
import type { TriageCardView } from "@/lib/triage/card-view";
import { escalatedReferences, internalUpvoteTallies } from "@/lib/triage/internal";
import { getTriageCard } from "@/lib/triage/store";
import { staffFacts } from "@/lib/staff/board";
import type { ReadStaffFacts } from "./facts";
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

/** Where an item stands. A placement not yet confirmed is a draft, shown to every staff member. */
function standing(placement: WorkItemPlacement | undefined): Standing {
  const savedLane: BoardLane = placement?.savedLane ?? "needs_decision";
  const draftLane = placement?.draftLane ?? null;
  return {
    lane: draftLane ?? savedLane,
    draft: draftLane !== null,
    savedLane,
    locked: placement?.savedLane != null && DELIVERY_OWNED.includes(placement.savedLane),
  };
}

/**
 * Every active work item: each approved feedback group that has a report in
 * it, as one card, then every other report as a card of its own. A report is
 * a card from the moment it arrives: awaiting a grouping job, proposed for a
 * group nobody approved, held back or left alone, it is on the board once.
 * Nothing here approves or decides anything.
 *
 * Archived work is left out. Reports, distinct firms and revenue count a firm
 * once however many reports it has, its revenue once. Staff votes are kept
 * apart from those counts: the distinct staff members who voted for the item
 * or any of its reports. An item is urgent when any of its reports is
 * escalated, and AI flagged when a flag on it is still unsettled.
 *
 * This is the read the Reach and Revenue previews and the Linear handoff
 * build on.
 */
export async function listWorkItems(
  db: Db,
  viewer: BoardViewer,
  readFacts: ReadStaffFacts = staffFacts,
): Promise<WorkItem[]> {
  const [groups, every, rankings, placements, facts, links] = await Promise.all([
    listApprovedGroups(db),
    db
      .select({
        reference: reports.reference,
        createdAt: reports.createdAt,
        acknowledgedAt: reports.acknowledgedAt,
        comment: reports.comment,
        firmId: reports.firmId,
        firmName: firms.name,
        monthlyRecurringRevenueCents: firms.monthlyRecurringRevenueCents,
        customerName: attorneys.name,
        taskTitle: tasks.title,
      })
      .from(reports)
      .leftJoin(firms, eq(firms.id, reports.firmId))
      .leftJoin(attorneys, eq(attorneys.id, reports.attorneyId))
      .leftJoin(tasks, eq(tasks.id, reports.taskId))
      .orderBy(asc(reports.createdAt), asc(reports.reference)),
    db
      .select({ ranking: workItemRankings, reference: reports.reference })
      .from(workItemRankings)
      .leftJoin(reports, eq(reports.id, workItemRankings.reportId)),
    db
      .select({ placement: workItemPlacements, reference: reports.reference })
      .from(workItemPlacements)
      .leftJoin(reports, eq(reports.id, workItemPlacements.reportId)),
    readFacts(db, viewer),
    linearLinks(db, viewer),
  ]);
  const detailOf = new Map(every.map((detail) => [detail.reference, detail]));
  const grouped = new Set(groups.flatMap((group) => group.references));
  const references = every.map((report) => report.reference);
  const [tallies, escalated] = await Promise.all([
    internalUpvoteTallies(db, references),
    escalatedReferences(db, references),
  ]);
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

  /** Staff support: each staff member once across the item and its reports. */
  const support = (key: string, own: readonly string[]) => {
    const keys = [key, ...own.map(reportKey)];
    const known = keys.flatMap((each) => facts.get(each) ?? []);
    if (known.length === 0) {
      // No staff facts for this item: the reports' own internal upvotes.
      return { internalUpvotes: own.reduce((sum, reference) => sum + (tallies.get(reference) ?? 0), 0) };
    }
    return {
      internalUpvotes: new Set(known.flatMap((fact) => fact.voters)).size,
      hasVoted: facts.get(key)?.hasVoted ?? false,
    };
  };

  const item = (
    key: string,
    kind: WorkItem["kind"],
    groupId: string | null,
    title: string,
    fullTitle: string,
    own: readonly string[],
    counts: GroupCounts,
  ): WorkItem => {
    const urgent = own.some((reference) => escalated.has(reference));
    const newest = own.reduce<Date | null>((latest, reference) => {
      const at = detailOf.get(reference)?.createdAt ?? null;
      return at !== null && (latest === null || at > latest) ? at : latest;
    }, null);
    return {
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
      ...support(key, own),
      unread:own.some(reference=>!detailOf.get(reference)?.acknowledgedAt),
      urgent,
      // A confirmed urgency settles the flag.
      aiFlagged: !urgent && [key, ...own.map(reportKey)].some((each) => facts.get(each)?.aiFlagged === true),
      ...(newest === null ? {} : { newestAt: newest.toISOString() }),
      ...standing(placementOf.get(key)),
      // Once linked, Linear owns the lane: the board cannot move the item.
      ...(links.has(key) ? { locked: true } : {}),
      linear: links.get(key) ?? null,
      ranking: rankingOf.get(key) ?? null,
    };
  };

  const active = (key: string) => facts.get(key)?.archived !== true;

  return [
    ...groups
      .filter((group) => group.references.length > 0 && active(groupKey(group.id)))
      .map((group) =>
        item(groupKey(group.id), "group", group.id, group.title, group.title, group.references, group.counts),
      ),
    ...every
      .filter((report) => !grouped.has(report.reference) && active(reportKey(report.reference)))
      .map((report) => {
        const words = { reference: report.reference, taskTitle: report.taskTitle, comment: report.comment };
        return item(
          reportKey(report.reference),
          "report",
          null,
          standAloneTitle(words),
          standAloneFullTitle(words),
          [report.reference],
          {
            reports: 1,
            // An unknown sender counts for no firm.
            firms: report.firmId === null ? 0 : 1,
            monthlyRecurringRevenueCents: report.monthlyRecurringRevenueCents ?? 0,
          },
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
      .where(and(eq(feedbackGroups.id, ref.groupId),isNull(feedbackGroups.dissolvedAt)));
    return group?.status === "approved" ? { groupId: group.id, reportId: null } : null;
  }
  // Every report that is not in an approved group is a work item of its own,
  // whatever has or has not been decided about its grouping.
  const [report] = await tx.select({ id: reports.id }).from(reports).where(eq(reports.reference, ref.reference));
  if (!report) return null;
  const [inGroup] = await tx
    .select({ id: feedbackGroups.id })
    .from(reportGroupings)
    .innerJoin(feedbackGroups, eq(feedbackGroups.id, reportGroupings.groupId))
    .where(and(eq(reportGroupings.reportId, report.id), eq(feedbackGroups.status, "approved"),isNull(feedbackGroups.dissolvedAt)));
  return inGroup ? null : { groupId: null, reportId: report.id };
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
  /** The key names no work item: no approved group, no report outside one. */
  | { status: "not_found" }
  /** Delivery status owns the item's lane; the board cannot move it. */
  | { status: "locked" };

/**
 * A staff member places a work item. The caller has checked the role.
 *
 * Declined (stored as `not_now`) is saved at once; so is returning the item
 * to Needs decision. Backlog and To do are staged as a draft: the confirmed
 * lane stays as it was until the draft is confirmed (`confirmDraftPlacements`).
 */
export async function placeWorkItem(
  db: Db | Tx,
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
