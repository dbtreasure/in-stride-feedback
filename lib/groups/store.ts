// Server only. Feedback groups: what AI proposes for a report, and what a
// staff member decides. The two live in separate tables. Nothing here puts a
// report in a group, or makes it stand alone, without a staff member.
import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";
import type { GrouperInput, GrouperResult } from "@/lib/ai/grouper";
import type { Db } from "@/lib/db/client";
import {
  attorneys,
  feedbackGroups,
  firms,
  groupProposals,
  jobs,
  personas,
  reportGroupings,
  reports,
} from "@/lib/db/schema";
import { PROPOSE_GROUP_JOB } from "@/lib/jobs/kinds";
import type { Tx } from "@/lib/jobs/runner";
import { countDistinctFirms } from "@/lib/reports/firms";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
import { cardJob } from "@/lib/tags/view";
import {
  summedRevenue,
  type CardGrouping,
  type GroupCounts,
  type GroupReview,
  type ReviewGroup,
  type ReviewRow,
} from "./view";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const MAX_GROUP_TITLE_CHARS = 120;
const MAX_REASON_CHARS = 500;
/** At most this many reports of a group are shown to the model. */
const MODEL_REPORTS_PER_GROUP = 25;

function cleanTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim().slice(0, MAX_GROUP_TITLE_CHARS);
}

function cleanReason(reason: string): string {
  return reason.trim().slice(0, MAX_REASON_CHARS) || "No reason was given.";
}

async function reportIdFor(db: Db | Tx, reference: string, activeOnly = false): Promise<string | null> {
  if (!REFERENCE_PATTERN.test(reference)) return null;
  const [report] = await db
    .select({ id: reports.id })
    .from(reports)
    .where(and(eq(reports.reference, reference), activeOnly ? isNull(reports.archivedAt) : undefined));
  return report?.id ?? null;
}

/** An open suggestion cannot make a group with only archived members active again. */
function activeGroup(db: Db | Tx) {
  const members = db.select({ one: sql`1` }).from(reportGroupings)
    .innerJoin(reports, eq(reports.id, reportGroupings.reportId))
    .where(and(eq(reportGroupings.groupId, feedbackGroups.id), isNull(reports.archivedAt)));
  const suggestions = db.select({ one: sql`1` }).from(groupProposals)
    .innerJoin(reports, eq(reports.id, groupProposals.reportId))
    .where(and(
      eq(groupProposals.groupId, feedbackGroups.id),
      inArray(groupProposals.status, ["proposed", "held"]),
      isNull(reports.archivedAt),
    ));
  return and(isNull(feedbackGroups.dissolvedAt), or(
    and(eq(feedbackGroups.status, "approved"), exists(members)),
    and(eq(feedbackGroups.status, "proposed"), exists(suggestions)),
  ));
}

/** Reuse an active group, but keep archived work intact under its original title. */
async function groupTitled(tx: Tx, title: string): Promise<string> {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : ` (${n})`;
    const candidate = title.slice(0, MAX_GROUP_TITLE_CHARS - suffix.length) + suffix;
    const [created] = await tx.insert(feedbackGroups).values({ title: candidate })
      .onConflictDoNothing({ target: feedbackGroups.title }).returning({ id: feedbackGroups.id });
    if (created) return created.id;
    const [group] = await tx.select({ id: feedbackGroups.id }).from(feedbackGroups)
      .where(and(eq(feedbackGroups.title, candidate), activeGroup(tx)));
    if (group) return group.id;
  }
}

/**
 * Removes groups that were only ever a proposal and that no report is in,
 * proposed for, or held back from any more.
 */
async function dropEmptyProposedGroups(tx: Tx, groupIds: (string | null)[]): Promise<void> {
  const ids = groupIds.filter((id): id is string => id !== null);
  if (ids.length === 0) return;
  await tx.delete(feedbackGroups).where(
    and(
      inArray(feedbackGroups.id, ids),
      eq(feedbackGroups.status, "proposed"),
      notExists(
        tx
          .select({ one: sql`1` })
          .from(groupProposals)
          .where(
            and(
              eq(groupProposals.groupId, feedbackGroups.id),
              inArray(groupProposals.status, ["proposed", "held"]),
            ),
          ),
      ),
      notExists(
        tx
          .select({ one: sql`1` })
          .from(reportGroupings)
          .where(eq(reportGroupings.groupId, feedbackGroups.id)),
      ),
    ),
  );
}

/** Withdraw rating-only grouping evidence while the caller holds the report lock. */
export async function withdrawGroupProposal(tx: Tx, reportId: string): Promise<void> {
  const removed = await tx.delete(groupProposals)
    .where(and(eq(groupProposals.reportId, reportId), eq(groupProposals.status, "proposed")))
    .returning({ groupId: groupProposals.groupId });
  // Keep the staff decision, including the destination of a hold, but detach
  // the stale evidence so staff can review the new comment and include it.
  await tx.update(groupProposals)
    .set({
      reason: "The report changed after the original suggestion.",
      duplicateOfReportId: null,
      duplicateReason: null,
      jobId: null,
      evidenceVersion: null,
    })
    .where(eq(groupProposals.reportId, reportId));
  await dropEmptyProposedGroups(tx, removed.map(({ groupId }) => groupId));
}

/**
 * Stores what one AI run proposed for a report, as a proposal only. This is
 * the one place a group proposal is written.
 *
 * Only an undecided proposal is replaced. Whatever a staff member decided
 * stands: a report already placed in a group or standing alone gets no new
 * proposal, and a proposal that was approved, held back or dismissed is never
 * touched. Returns whether the proposal was stored.
 *
 * Whether the result is still about the report's current evidence is the
 * caller's check: the job calls this inside `storeIfEvidenceCurrent`
 * (lib/assessment/evidence.ts), passing that transaction.
 *
 * A new group is written as a proposed group, so later reports can be proposed
 * for it; a proposed group left with no report is removed again.
 */
export async function storeGroupProposal(
  db: Db | Tx,
  input: {
    reportId: string;
    jobId: string;
    /** The evidence version the run read. */
    evidenceVersion: number | null;
    result: GrouperResult;
  },
): Promise<{ stored: boolean }> {
  const { placement, duplicateOf } = input.result;
  return db.transaction(async (tx) => {
    const [report] = await tx
      .select({ id: reports.id })
      .from(reports)
      .where(eq(reports.id, input.reportId));
    if (!report) return { stored: false };

    const [placed] = await tx
      .select({ reportId: reportGroupings.reportId })
      .from(reportGroupings)
      .where(eq(reportGroupings.reportId, input.reportId));
    const [earlier] = await tx
      .select({ status: groupProposals.status, groupId: groupProposals.groupId })
      .from(groupProposals)
      .where(eq(groupProposals.reportId, input.reportId));
    if (placed || (earlier && earlier.status !== "proposed")) return { stored: false };

    let groupId: string | null = null;
    if (placement.kind === "existing") {
      const [group] = UUID_PATTERN.test(placement.groupId)
        ? await tx
            .select({ id: feedbackGroups.id })
            .from(feedbackGroups)
            .where(and(eq(feedbackGroups.id, placement.groupId), activeGroup(tx)))
        : [];
      // Failing the attempt has the job ask again, with the groups as they are now.
      if (!group) throw new Error("The grouping model named a group that does not exist.");
      groupId = group.id;
    } else if (placement.kind === "new") {
      const title = cleanTitle(placement.title);
      if (!title) throw new Error("The grouping model gave a new group no title.");
      groupId = await groupTitled(tx, title);
    }

    const duplicateId = duplicateOf ? await reportIdFor(tx, duplicateOf.reference, true) : null;
    const isDuplicate = duplicateId !== null && duplicateId !== input.reportId;

    await tx
      .delete(groupProposals)
      .where(and(eq(groupProposals.reportId, input.reportId), eq(groupProposals.status, "proposed")));
    await tx.insert(groupProposals).values({
      reportId: input.reportId,
      groupId,
      reason: cleanReason(input.result.reason),
      duplicateOfReportId: isDuplicate ? duplicateId : null,
      duplicateReason: isDuplicate && duplicateOf ? cleanReason(duplicateOf.reason) : null,
      jobId: input.jobId,
      evidenceVersion: input.evidenceVersion,
    });
    if (earlier && earlier.groupId !== groupId) await dropEmptyProposedGroups(tx, [earlier.groupId]);
    return { stored: true };
  });
}

type LoadedRow = ReviewRow & {
  emailSubject: string | null;
  id: string;
  groupId: string | null;
  monthlyRecurringRevenueCents: number | null;
};

/**
 * Every report a staff member has placed, or that has an undecided or held
 * proposal, with where it stands. Oldest first.
 */
async function loadRows(db: Db | Tx, activeOnly = false): Promise<LoadedRow[]> {
  const duplicate = alias(reports, "duplicate");
  const rows = await db
    .select({
      id: reports.id,
      reference: reports.reference,
      customerName: attorneys.name,
      firmId: reports.firmId,
      firmName: firms.name,
      monthlyRecurringRevenueCents: firms.monthlyRecurringRevenueCents,
      rating: reports.rating,
      emailSubject: reports.emailSubject,
      comment: reports.comment,
      placedReportId: reportGroupings.reportId,
      placedGroupId: reportGroupings.groupId,
      proposalStatus: groupProposals.status,
      proposedGroupId: groupProposals.groupId,
      reason: groupProposals.reason,
      duplicateReference: duplicate.reference,
      duplicateReason: groupProposals.duplicateReason,
    })
    .from(reports)
    .leftJoin(reportGroupings, eq(reportGroupings.reportId, reports.id))
    .leftJoin(groupProposals, eq(groupProposals.reportId, reports.id))
    .leftJoin(duplicate, and(eq(duplicate.id, groupProposals.duplicateOfReportId), isNull(duplicate.archivedAt)))
    .leftJoin(attorneys, eq(attorneys.id, reports.attorneyId))
    .leftJoin(firms, eq(firms.id, reports.firmId))
    .where(and(
      activeOnly ? isNull(reports.archivedAt) : undefined,
      or(isNotNull(reportGroupings.reportId), inArray(groupProposals.status, ["proposed", "held"])),
    ))
    .orderBy(asc(reports.createdAt), asc(reports.reference));

  return rows.map((row) => {
    const placed = row.placedReportId !== null;
    // AI's words are shown with a decided report only where its proposal was the one approved.
    const fromProposal = placed ? row.proposalStatus === "approved" : true;
    return {
      id: row.id,
      reference: row.reference,
      customerName: row.customerName,
      firmId: row.firmId,
      firmName: row.firmName,
      monthlyRecurringRevenueCents: row.monthlyRecurringRevenueCents,
      rating: row.rating,
      emailSubject: row.emailSubject,
      comment: row.comment,
      state: placed ? "member" : row.proposalStatus === "held" ? "held" : "proposed",
      groupId: placed ? row.placedGroupId : row.proposedGroupId,
      reason: fromProposal ? row.reason : null,
      duplicateOf:
        fromProposal && row.duplicateReference !== null
          ? { reference: row.duplicateReference, reason: row.duplicateReason ?? "" }
          : null,
    };
  });
}

function reviewRow(row: LoadedRow): ReviewRow {
  return {
    reference: row.reference,
    customerName: row.customerName,
    firmId: row.firmId,
    firmName: row.firmName,
    rating: row.rating,
    comment: row.comment,
    state: row.state,
    reason: row.reason,
    duplicateOf: row.duplicateOf,
  };
}

/**
 * The group review: every group with each original report in it, proposed for
 * it or held back from it, and the reports that stand alone. For staff only:
 * the caller checks the role first.
 */
export async function getGroupReview(db: Db): Promise<GroupReview> {
  const [groups, rows, [waiting]] = await Promise.all([
    db.select().from(feedbackGroups).where(isNull(feedbackGroups.dissolvedAt)).orderBy(asc(feedbackGroups.createdAt), asc(feedbackGroups.title)),
    loadRows(db),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(jobs)
      .where(
        and(
          eq(jobs.kind, PROPOSE_GROUP_JOB),
          inArray(jobs.state, ["pending", "running", "retrying"]),
        ),
      ),
  ]);

  const reviewGroups: ReviewGroup[] = [];
  for (const group of groups) {
    const own = rows.filter((row) => row.groupId === group.id);
    // A proposed group nobody is proposed for any more has nothing to review.
    if (own.length === 0 && group.status === "proposed") continue;
    reviewGroups.push({
      id: group.id,
      title: group.title,
      status: group.status,
      rehearsal: group.rehearsal,
      rows: own.map(reviewRow),
      counts: await countMembers(db, own.filter((row) => row.state === "member")),
    });
  }
  return {
    groups: reviewGroups,
    standAlone: rows.filter((row) => row.groupId === null).map(reviewRow),
    waitingJobs: waiting?.count ?? 0,
  };
}

/**
 * The groups as the grouping model is shown them: approved or still proposed,
 * each with the reports in it or proposed for it, leaving out the report
 * being asked about.
 */
export async function listGroupsForModel(
  db: Db,
  exceptReportId: string,
): Promise<GrouperInput["groups"]> {
  const [groups, rows] = await Promise.all([
    db.select().from(feedbackGroups).where(activeGroup(db))
      .orderBy(asc(feedbackGroups.createdAt), asc(feedbackGroups.title)),
    loadRows(db, true),
  ]);
  return groups.map((group) => ({
    id: group.id,
    title: group.title,
    approved: group.status === "approved",
    reports: rows
      .filter((row) => row.groupId === group.id && row.id !== exceptReportId)
      .slice(0, MODEL_REPORTS_PER_GROUP)
      .map(({ reference, firmName, rating, emailSubject, comment }) => ({ reference, firmName, rating, emailSubject, comment })),
  }));
}

export type ApproveGroupResult =
  | { status: "ok" }
  /** There is no group with this id. */
  | { status: "not_found" };

/**
 * A staff member approves a group as reviewed. Every report proposed for the
 * group, or held back from it earlier, joins it, except those named in
 * `excluded`, which are held for review: still listed under the group, in no
 * group, and left alone by later AI runs.
 *
 * The group itself becomes approved once a report is in it. Approving again
 * takes in reports proposed since, or held ones no longer excluded.
 */
export async function approveGroup(
  db: Db,
  input: { groupId: string; excluded: readonly string[]; personaId: string },
): Promise<ApproveGroupResult> {
  if (!UUID_PATTERN.test(input.groupId)) return { status: "not_found" };
  const excluded = new Set(input.excluded);
  return db.transaction(async (tx) => {
    const [group] = await tx
      .select({ id: feedbackGroups.id })
      .from(feedbackGroups)
      .where(eq(feedbackGroups.id, input.groupId))
      .for("update");
    if (!group) return { status: "not_found" };

    const open = await tx
      .select({
        id: groupProposals.id,
        reportId: groupProposals.reportId,
        reference: reports.reference,
      })
      .from(groupProposals)
      .innerJoin(reports, eq(reports.id, groupProposals.reportId))
      .where(
        and(
          eq(groupProposals.groupId, input.groupId),
          inArray(groupProposals.status, ["proposed", "held"]),
        ),
      )
      .for("update", { of: groupProposals });

    const decided = { decidedBy: input.personaId, decidedAt: sql`now()` };
    const joining = open.filter((proposal) => !excluded.has(proposal.reference));
    const holding = open.filter((proposal) => excluded.has(proposal.reference));
    if (joining.length > 0) {
      await tx
        .insert(reportGroupings)
        .values(
          joining.map((proposal) => ({
            reportId: proposal.reportId,
            groupId: input.groupId,
            origin: "proposal" as const,
            decidedBy: input.personaId,
          })),
        )
        .onConflictDoNothing({ target: reportGroupings.reportId });
      await tx
        .update(groupProposals)
        .set({ status: "approved", ...decided })
        .where(inArray(groupProposals.id, joining.map((proposal) => proposal.id)));
    }
    if (holding.length > 0) {
      await tx
        .update(groupProposals)
        .set({ status: "held", ...decided })
        .where(inArray(groupProposals.id, holding.map((proposal) => proposal.id)));
    }

    const [member] = await tx
      .select({ reportId: reportGroupings.reportId })
      .from(reportGroupings)
      .where(eq(reportGroupings.groupId, input.groupId))
      .limit(1);
    if (member) {
      await tx
        .update(feedbackGroups)
        .set({ status: "approved", approvedBy: input.personaId, approvedAt: sql`now()` })
        .where(and(eq(feedbackGroups.id, input.groupId), eq(feedbackGroups.status, "proposed")));
    }
    return { status: "ok" };
  });
}

/** Where a staff member puts a report by hand. */
export type HandPlacement =
  | { kind: "group"; groupId: string }
  | { kind: "new_group"; title: string }
  | { kind: "stand_alone" };

export type PlaceReportResult =
  | { status: "ok" }
  /** There is no report with this reference. */
  | { status: "not_found" }
  | { status: "unknown_group" }
  | { status: "invalid_title" };

/**
 * A staff member places a report by hand: in an existing group, in a new
 * group, or standing alone. It needs no proposal and no finished job, and
 * replaces any earlier placement of the report. A group a staff member puts a
 * report in is approved by that act.
 *
 * AI's proposal for the report is settled with it: approved if this is what
 * it proposed, dismissed otherwise.
 */
export async function placeReport(
  db: Db,
  input: { reference: string; placement: HandPlacement; personaId: string },
): Promise<PlaceReportResult> {
  const { placement } = input;
  return db.transaction(async (tx) => {
    const reportId = await reportIdFor(tx, input.reference);
    if (reportId === null) return { status: "not_found" };

    let groupId: string | null = null;
    if (placement.kind === "group") {
      const [group] = UUID_PATTERN.test(placement.groupId)
        ? await tx
            .select({ id: feedbackGroups.id })
            .from(feedbackGroups)
            .where(eq(feedbackGroups.id, placement.groupId))
        : [];
      if (!group) return { status: "unknown_group" };
      groupId = group.id;
    } else if (placement.kind === "new_group") {
      const title = cleanTitle(placement.title);
      if (!title) return { status: "invalid_title" };
      groupId = await groupTitled(tx, title);
    }

    const [proposal] = await tx
      .select({ id: groupProposals.id, groupId: groupProposals.groupId, status: groupProposals.status })
      .from(groupProposals)
      .where(eq(groupProposals.reportId, reportId))
      .for("update");
    const [earlier] = await tx
      .select({ groupId: reportGroupings.groupId })
      .from(reportGroupings)
      .where(eq(reportGroupings.reportId, reportId));
    const open =
      proposal && (proposal.status === "proposed" || proposal.status === "held") ? proposal : null;
    const asProposed = open !== null && open.groupId === groupId;

    await tx
      .insert(reportGroupings)
      .values({ reportId, groupId, origin: asProposed ? "proposal" : "manual", decidedBy: input.personaId })
      .onConflictDoUpdate({
        target: reportGroupings.reportId,
        set: { groupId, origin: "manual", decidedBy: input.personaId, createdAt: sql`now()` },
      });
    if (open) {
      await tx
        .update(groupProposals)
        .set({
          status: asProposed ? "approved" : "dismissed",
          decidedBy: input.personaId,
          decidedAt: sql`now()`,
        })
        .where(eq(groupProposals.id, open.id));
    }
    if (groupId !== null) {
      await tx
        .update(feedbackGroups)
        .set({ status: "approved", approvedBy: input.personaId, approvedAt: sql`now()` })
        .where(and(eq(feedbackGroups.id, groupId), eq(feedbackGroups.status, "proposed")));
    }
    await dropEmptyProposedGroups(
      tx,
      [proposal?.groupId ?? null, earlier?.groupId ?? null].filter((id) => id !== groupId),
    );
    return { status: "ok" };
  });
}

/**
 * The grouping of one report as its triage card would show it, or null when
 * there is no such report. For staff only: the caller checks the role first.
 * It reads the same whatever the job is doing, so a report can always be
 * grouped by hand.
 */
export async function getCardGrouping(db: Db, reference: string): Promise<CardGrouping | null> {
  const reportId = await reportIdFor(db, reference);
  if (reportId === null) return null;

  const duplicate = alias(reports, "duplicate");
  const [[placed], [proposal], groups, [job]] = await Promise.all([
    db
      .select({
        groupId: feedbackGroups.id,
        title: feedbackGroups.title,
        origin: reportGroupings.origin,
        decidedBy: personas.name,
      })
      .from(reportGroupings)
      .innerJoin(personas, eq(personas.id, reportGroupings.decidedBy))
      .leftJoin(feedbackGroups, eq(feedbackGroups.id, reportGroupings.groupId))
      .where(eq(reportGroupings.reportId, reportId)),
    db
      .select({
        status: groupProposals.status,
        reason: groupProposals.reason,
        groupId: feedbackGroups.id,
        title: feedbackGroups.title,
        groupStatus: feedbackGroups.status,
        duplicateReference: duplicate.reference,
        duplicateReason: groupProposals.duplicateReason,
      })
      .from(groupProposals)
      .leftJoin(feedbackGroups, eq(feedbackGroups.id, groupProposals.groupId))
      .leftJoin(duplicate, and(eq(duplicate.id, groupProposals.duplicateOfReportId), isNull(duplicate.archivedAt)))
      .where(
        and(
          eq(groupProposals.reportId, reportId),
          inArray(groupProposals.status, ["proposed", "held"]),
        ),
      ),
    db
      .select({ id: feedbackGroups.id, title: feedbackGroups.title, status: feedbackGroups.status })
      .from(feedbackGroups)
      .orderBy(asc(feedbackGroups.createdAt), asc(feedbackGroups.title)),
    db
      .select()
      .from(jobs)
      .where(and(eq(jobs.reportId, reportId), eq(jobs.kind, PROPOSE_GROUP_JOB)))
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(1),
  ]);

  return {
    placement: placed
      ? {
          group:
            placed.groupId !== null && placed.title !== null
              ? { id: placed.groupId, title: placed.title }
              : null,
          origin: placed.origin,
          decidedBy: placed.decidedBy,
        }
      : null,
    proposal:
      proposal && (proposal.status === "proposed" || proposal.status === "held")
        ? {
            group:
              proposal.groupId !== null && proposal.title !== null && proposal.groupStatus !== null
                ? { id: proposal.groupId, title: proposal.title, status: proposal.groupStatus }
                : null,
            reason: proposal.reason,
            state: proposal.status,
            duplicateOf:
              proposal.duplicateReference !== null
                ? { reference: proposal.duplicateReference, reason: proposal.duplicateReason ?? "" }
                : null,
          }
        : null,
    groups,
    job: job ? cardJob(job) : null,
  };
}

// ---------------------------------------------------------------------------
// Counts, for the group review, the Kanban board and the Reach and Revenue
// previews. They read only what staff decided (`report_groupings`): a proposed
// or held report is in no count, and internal upvotes are no part of them.
// ---------------------------------------------------------------------------

/**
 * Counts reports a staff member placed together. Firms are counted by the one
 * rule every firm count uses (lib/reports/firms.ts): a firm with several
 * reports, such as an original and its follow-up, once, and a report from an
 * unknown sender for no firm. Each counted firm's revenue is added once.
 */
async function countMembers(
  db: Db | Tx,
  members: readonly { id: string; firmId: string | null; monthlyRecurringRevenueCents: number | null }[],
): Promise<GroupCounts> {
  return {
    reports: members.length,
    firms: await countDistinctFirms(
      db,
      members.map((member) => member.id),
    ),
    monthlyRecurringRevenueCents: summedRevenue(members),
  };
}

async function memberRows(db: Db | Tx, where: ReturnType<typeof and>) {
  return db
    .select({
      id: reports.id,
      groupId: reportGroupings.groupId,
      reference: reports.reference,
      firmId: reports.firmId,
      monthlyRecurringRevenueCents: firms.monthlyRecurringRevenueCents,
    })
    .from(reportGroupings)
    .innerJoin(reports, eq(reports.id, reportGroupings.reportId))
    .leftJoin(firms, eq(firms.id, reports.firmId))
    .where(where)
    .orderBy(asc(reports.createdAt), asc(reports.reference));
}

/**
 * A group's report count, distinct firm count and the summed monthly
 * recurring revenue of those firms, or null when there is no such group.
 */
export async function getGroupCounts(db: Db, groupId: string): Promise<GroupCounts | null> {
  if (!UUID_PATTERN.test(groupId)) return null;
  const [group] = await db
    .select({ id: feedbackGroups.id })
    .from(feedbackGroups)
    .where(eq(feedbackGroups.id, groupId));
  if (!group) return null;
  return countMembers(db, await memberRows(db, and(eq(reportGroupings.groupId, groupId))));
}

/** An approved feedback group with its counts. */
export type CountedGroup = {
  id: string;
  title: string;
  rehearsal: boolean;
  /** The references of the reports in the group, oldest first. */
  references: string[];
  counts: GroupCounts;
};

/** Every approved feedback group with its counts, oldest first. */
export async function listApprovedGroups(db: Db): Promise<CountedGroup[]> {
  const [groups, members] = await Promise.all([
    db
      .select()
      .from(feedbackGroups)
      .where(and(eq(feedbackGroups.status, "approved"), isNull(feedbackGroups.dissolvedAt)))
      .orderBy(asc(feedbackGroups.createdAt), asc(feedbackGroups.title)),
    memberRows(db, and(isNotNull(reportGroupings.groupId))),
  ]);
  const counted: CountedGroup[] = [];
  for (const group of groups) {
    const own = members.filter((member) => member.groupId === group.id);
    counted.push({
      id: group.id,
      title: group.title,
      rehearsal: group.rehearsal,
      references: own.map((member) => member.reference),
      counts: await countMembers(db, own),
    });
  }
  return counted;
}

/** A report a staff member decided stands alone, with its counts: one report, its firm if it has one. */
export type CountedStandAlone = { reference: string; counts: GroupCounts };

/** Every report that stands alone by a staff member's decision, oldest first. */
export async function listStandAloneReports(db: Db): Promise<CountedStandAlone[]> {
  const rows = await memberRows(db, and(isNull(reportGroupings.groupId)));
  const counted: CountedStandAlone[] = [];
  for (const row of rows) counted.push({ reference: row.reference, counts: await countMembers(db, [row]) });
  return counted;
}
