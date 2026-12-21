// Server only. An approval is one decision, even when it spans several groups.
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { STAFF_ROLES, type Persona } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import {
  feedbackGroups,
  groupProposals,
  linearDrafts,
  linearReportLinks,
  reportGroupings,
  reports,
  workItemPlacements,
} from "@/lib/db/schema";
import { MAX_GROUP_TITLE_CHARS } from "@/lib/groups/store";
import { groupDraftCondition } from "@/lib/linear/links";
import { LINEAR_REPORT_COMMENT_JOB } from "@/lib/jobs/kinds";
import { enqueueJob, type Tx } from "@/lib/jobs/runner";
import { holdExcludedProposals } from "./exclusions";
import type { GroupingAction } from "./types";

/** Only these messages are safe to return to staff in the API response. */
export class GroupingConflictError extends Error {}

const stale = () => new Error("This grouping has changed. Refresh and review the reports again.");

/** The one issue this membership can follow, including links inherited before regrouping. */
async function groupIssue(tx: Tx, groupId: string) {
  // Use the same lock as confirmation. Do not wait while holding report
  // locks: a confirmation may itself be saving the report's placement.
  const drafts = await tx
    .select({
      id: linearDrafts.id,
      groupId: linearDrafts.groupId,
      reportId: linearDrafts.reportId,
      status: linearDrafts.status,
      attempts: linearDrafts.attempts,
      available: sql<boolean>`pg_try_advisory_xact_lock(hashtextextended('linear-draft:' || ${linearDrafts.id}::text, 0))`,
    })
    .from(linearDrafts)
    .where(groupDraftCondition(tx, groupId))
    .orderBy(asc(linearDrafts.id))
    .for("update");
  if (drafts.some((draft) => !draft.available)) {
    throw new GroupingConflictError("A Linear handoff is in progress. Wait for it to finish and try again.");
  }
  if (drafts.some((draft) => draft.status === "unconfirmed" || (draft.status === "draft" && draft.attempts > 0))) {
    throw new GroupingConflictError("Retry the unconfirmed Linear handoff before changing this group.");
  }
  const issues = drafts.filter((draft) => draft.status === "linked");
  if (issues.length > 1) {
    throw new GroupingConflictError("These reports link to different Linear issues. Group reports for one issue at a time.");
  }
  return issues[0];
}

/** Existing evidence already appeared on the original issue. Only additions need a comment. */
async function inheritIssue(tx: Tx, groupId: string, reportIds: string[], needsComment: boolean) {
  const issue = await groupIssue(tx, groupId);
  if (!issue) return;

  if (needsComment && issue.groupId !== groupId) {
    const members = await tx
      .select({ id: reportGroupings.reportId, inherited: linearReportLinks.id })
      .from(reportGroupings)
      .leftJoin(linearReportLinks, and(
        eq(linearReportLinks.reportId, reportGroupings.reportId),
        eq(linearReportLinks.draftId, issue.id),
      ))
      .where(eq(reportGroupings.groupId, groupId));
    const known = members.filter(({ id, inherited }) => id === issue.reportId || inherited);
    const joining = new Set(reportIds);
    // If the issue arrived with a report, it now governs the whole group.
    if (known.every(({ id }) => joining.has(id))) {
      const [source] = await tx.select().from(workItemPlacements)
        .where(inArray(workItemPlacements.reportId, known.map(({ id }) => id)));
      if (source) {
        const lane = { savedLane: source.savedLane ?? source.draftLane, draftLane: null, placedBy: source.placedBy };
        await tx.insert(workItemPlacements).values({ groupId, ...lane }).onConflictDoUpdate({
          target: workItemPlacements.groupId, set: { ...lane, updatedAt: sql`now()` },
        });
      }
    }
    reportIds = members.map(({ id }) => id);
  }
  // A direct report draft already records its own evidence. The unique
  // report/draft pair below makes subsequent splits and joins idempotent.
  reportIds = reportIds.filter((id) => id !== issue.reportId);
  if (!reportIds.length) return;
  const links = await tx
    .insert(linearReportLinks)
    .values(reportIds.map((reportId) => ({ reportId, draftId: issue.id, needsComment })))
    .onConflictDoNothing()
    .returning({ id: linearReportLinks.id, reportId: linearReportLinks.reportId });
  if (needsComment) {
    for (const link of links) {
      await enqueueJob(tx, {
        kind: LINEAR_REPORT_COMMENT_JOB,
        reportId: link.reportId,
        payload: { linkId: link.id },
      });
    }
  }
}

/** Also used when an archive operation removes only some members of a group. */
export async function splitReport(tx: Tx, actor: Persona, reference: string) {
  if (!STAFF_ROLES.includes(actor.role)) throw new Error("Staff access required.");
  const [report] = await tx
    .select({ id: reports.id })
    .from(reports)
    .where(and(eq(reports.reference, reference), isNull(reports.archivedAt)))
    .for("update");
  if (!report) throw stale();
  const reportId = report.id;
  const [placement] = await tx.select().from(reportGroupings).where(eq(reportGroupings.reportId, reportId));
  const groupId = placement?.groupId;
  if (!groupId) throw stale();
  const [group] = await tx
    .select()
    .from(feedbackGroups)
    .where(and(eq(feedbackGroups.id, groupId), isNull(feedbackGroups.dissolvedAt)))
    .for("update");
  if (group?.status !== "approved") throw stale();

  const members = await tx
    .select({ id: reportGroupings.reportId })
    .from(reportGroupings)
    .where(eq(reportGroupings.groupId, groupId))
    .for("update");
  if (!members.some(({ id }) => id === reportId)) throw stale();
  const dissolve = members.length <= 2;
  const leaving = dissolve ? members.map(({ id }) => id) : [reportId];
  await inheritIssue(tx, groupId, leaving, false);
  await tx
    .update(reportGroupings)
    .set({ groupId: null, origin: "manual", decidedBy: actor.id, createdAt: sql`now()` })
    .where(inArray(reportGroupings.reportId, leaving));

  // Carry over the group's lane, keeping a staged decision separate from a saved one.
  const [lane] = await tx.select().from(workItemPlacements).where(eq(workItemPlacements.groupId, groupId));
  if (lane) {
    const decision = { savedLane: lane.savedLane, draftLane: lane.draftLane, placedBy: lane.placedBy };
    await tx
      .insert(workItemPlacements)
      .values(leaving.map((id) => ({ reportId: id, ...decision })))
      .onConflictDoUpdate({
        target: workItemPlacements.reportId,
        set: { ...decision, updatedAt: sql`now()` },
      });
  }
  if (dissolve) {
    // Deleting this row would cascade into the original Linear draft, votes and notes.
    const suffix = ` [dissolved ${groupId}]`;
    await tx
      .update(feedbackGroups)
      .set({
        dissolvedAt: sql`now()`,
        title: group.title.slice(0, MAX_GROUP_TITLE_CHARS - suffix.length) + suffix,
      })
      .where(eq(feedbackGroups.id, groupId));
    await tx
      .update(groupProposals)
      .set({ status: "dismissed", decidedBy: actor.id, decidedAt: sql`now()` })
      .where(and(eq(groupProposals.groupId, groupId), inArray(groupProposals.status, ["proposed", "held"])));
  }
}

export async function mutateGrouping(db: Db, actor: Persona, action: GroupingAction): Promise<void> {
  if (!STAFF_ROLES.includes(actor.role)) throw new Error("Staff access required.");
  if (action.type === "split") return db.transaction((tx) => splitReport(tx, actor, action.reference));
  const references =
    action.type === "group" ? action.references : action.assignments.map(({ reference }) => reference);
  if (
    references.length < (action.type === "group" ? 2 : 1) ||
    new Set(references).size !== references.length
  ) {
    throw new Error("Select distinct reports. A new group requires at least two.");
  }

  await db.transaction(async (tx) => {
    // Serialize competing approvals, evidence changes and archival for the selected reports.
    const selected = await tx
      .select({ id: reports.id, reference: reports.reference, version: reports.evidenceVersion })
      .from(reports)
      .where(and(inArray(reports.reference, references), isNull(reports.archivedAt)))
      .orderBy(asc(reports.id))
      .for("update");
    if (selected.length !== references.length) throw stale();
    if (action.excluded?.some(({ reference, groupId }) =>
      references.includes(reference) || (action.type === "group" && groupId !== action.groupId)
    )) throw stale();
    await holdExcludedProposals(tx, action.excluded ?? [], actor.id);

    const ids = selected.map(({ id }) => id);
    const placed = await tx.select().from(reportGroupings).where(inArray(reportGroupings.reportId, ids));
    if (placed.some(({ groupId }) => groupId !== null)) throw stale();

    const byReference = new Map<string, string>();
    if (action.type === "group") {
      const title = action.title.replace(/\s+/g, " ").trim();
      if (!title || title.length > MAX_GROUP_TITLE_CHARS)
        throw new Error("Enter a group name of 1–120 characters.");
      const approval = { title, status: "approved" as const, approvedBy: actor.id, approvedAt: sql`now()` };
      const [group] =
        action.groupId !== undefined
          ? await tx
              .update(feedbackGroups)
              .set(approval)
              .where(
                and(
                  eq(feedbackGroups.id, action.groupId),
                  eq(feedbackGroups.status, "proposed"),
                  isNull(feedbackGroups.dissolvedAt)
                )
              )
              .returning()
          : await tx.insert(feedbackGroups).values(approval).onConflictDoNothing().returning();
      if (!group) throw new Error("That group name is taken or the suggestion has changed.");
      for (const reference of references) byReference.set(reference, group.id);
    } else {
      for (const { reference, groupId } of action.assignments) byReference.set(reference, groupId);
      const targets = [...new Set(byReference.values())];
      const groups = await tx
        .select({ id: feedbackGroups.id })
        .from(feedbackGroups)
        .where(
          and(
            inArray(feedbackGroups.id, targets),
            eq(feedbackGroups.status, "approved"),
            isNull(feedbackGroups.dissolvedAt)
          )
        )
        .orderBy(asc(feedbackGroups.id))
        .for("update");
      const members = await tx
        .select({ groupId: reportGroupings.groupId, archivedAt: reports.archivedAt })
        .from(reportGroupings)
        .innerJoin(reports, eq(reports.id, reportGroupings.reportId))
        .where(inArray(reportGroupings.groupId, targets));
      if (
        groups.length !== targets.length ||
        groups.some(
          ({ id }) => !members.some((member) => member.groupId === id && member.archivedAt === null)
        )
      )
        throw stale();
    }

    const proposals = await tx
      .select()
      .from(groupProposals)
      .where(and(inArray(groupProposals.reportId, ids), inArray(groupProposals.status, ["proposed", "held"])))
      .for("update");
    const proposalById = new Map(proposals.map((proposal) => [proposal.reportId, proposal]));
    const suggested = action.type === "assign" || action.groupId !== undefined;
    const joining = new Map<string, string[]>();
    const rows = selected.map(({ id, reference, version }): typeof reportGroupings.$inferInsert => {
      const destination = byReference.get(reference);
      if (!destination) throw stale();
      const proposal = proposalById.get(id);
      if (
        suggested &&
        (proposal?.groupId !== destination ||
          (proposal.evidenceVersion !== null && proposal.evidenceVersion !== version))
      )
        throw stale();
      const group = joining.get(destination) ?? [];
      group.push(id);
      joining.set(destination, group);
      return {
        reportId: id,
        groupId: destination,
        decidedBy: actor.id,
        origin: suggested ? "proposal" : "manual",
      };
    });
    await tx
      .insert(reportGroupings)
      .values(rows)
      .onConflictDoUpdate({
        target: reportGroupings.reportId,
        set: {
          groupId: sql`excluded.group_id`,
          origin: sql`excluded.origin`,
          decidedBy: actor.id,
          createdAt: sql`now()`,
        },
      });
    if (proposals.length) {
      await tx
        .update(groupProposals)
        .set({ status: suggested ? "approved" : "dismissed", decidedBy: actor.id, decidedAt: sql`now()` })
        .where(
          inArray(
            groupProposals.id,
            proposals.map(({ id }) => id)
          )
        );
    }
    await tx
      .update(reports)
      .set({ acknowledgedBy: actor.id, acknowledgedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(inArray(reports.id, ids), isNull(reports.acknowledgedBy)));
    for (const [groupId, reportIds] of joining) await inheritIssue(tx, groupId, reportIds, true);
  });
}
