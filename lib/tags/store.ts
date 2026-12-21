// Server only. A report's tags and the AI proposals for them. Proposals live
// in their own table: nothing here makes a tag without a staff member.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import {
  jobs,
  personas,
  reportTags,
  reports,
  tagProposals,
  tags,
  type Tag,
} from "@/lib/db/schema";
import { PROPOSE_TAGS_JOB } from "@/lib/jobs/kinds";
import type { Tx } from "@/lib/jobs/runner";
import { cardJob, type CardTagging } from "./view";

const REFERENCE_PATTERN = /^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/;

/** At most this many proposals are kept from one AI answer. */
export const MAX_PROPOSALS = 5;
const MAX_REASON_CHARS = 500;

/** The seeded tag list, in the order staff see it. */
export async function listTags(db: Db | Tx): Promise<Tag[]> {
  return db.select().from(tags).orderBy(asc(tags.position));
}

async function reportIdFor(db: Db | Tx, reference: string): Promise<string | null> {
  if (!REFERENCE_PATTERN.test(reference)) return null;
  const [report] = await db
    .select({ id: reports.id })
    .from(reports)
    .where(eq(reports.reference, reference));
  return report?.id ?? null;
}

/**
 * The tagging section of one report's triage card, or null when there is no
 * such report. For staff only: the caller checks the role first.
 *
 * It reads the same whatever the job is doing, so a report can always be
 * tagged by hand.
 */
export async function getCardTagging(db: Db, reference: string): Promise<CardTagging | null> {
  const reportId = await reportIdFor(db, reference);
  if (reportId === null) return null;

  const [catalog, approved, proposed, [job]] = await Promise.all([
    listTags(db),
    db
      .select({
        id: reportTags.tagId,
        origin: reportTags.origin,
        addedBy: personas.name,
      })
      .from(reportTags)
      .innerJoin(personas, eq(personas.id, reportTags.addedBy))
      .where(eq(reportTags.reportId, reportId)),
    db
      .select({ tagId: tagProposals.tagId, reason: tagProposals.reason })
      .from(tagProposals)
      .where(and(eq(tagProposals.reportId, reportId), eq(tagProposals.status, "proposed"))),
    db
      .select()
      .from(jobs)
      .where(and(eq(jobs.reportId, reportId), eq(jobs.kind, PROPOSE_TAGS_JOB)))
      .orderBy(desc(jobs.createdAt), desc(jobs.id))
      .limit(1),
  ]);

  // Everything is listed in the catalog's order, so the card does not shuffle.
  const approvedById = new Map(approved.map((tag) => [tag.id, tag]));
  const proposedById = new Map(proposed.map((proposal) => [proposal.tagId, proposal]));
  return {
    tags: catalog.flatMap((tag) => {
      const on = approvedById.get(tag.id);
      return on ? [{ id: tag.id, label: tag.label, origin: on.origin, addedBy: on.addedBy }] : [];
    }),
    proposals: catalog.flatMap((tag) => {
      const proposal = proposedById.get(tag.id);
      return proposal ? [{ tagId: tag.id, label: tag.label, reason: proposal.reason }] : [];
    }),
    available: catalog
      .filter((tag) => !approvedById.has(tag.id) && !proposedById.has(tag.id))
      .map(({ id, label, description }) => ({ id, label, description })),
    job: job ? cardJob(job) : null,
  };
}

export type TagChangeResult =
  | { status: "ok" }
  /** There is no report with this reference. */
  | { status: "not_found" }
  /** The tag is not in the seeded list. */
  | { status: "unknown_tag" }
  /** AI has no undecided proposal of this tag for this report. */
  | { status: "no_proposal" };

/**
 * A staff member decides one AI proposal. Approving makes it a tag of the
 * report; dismissing does not, and AI will not propose it again. Repeating a
 * decision already made changes nothing.
 */
export async function decideTagProposal(
  db: Db,
  input: { reference: string; tagId: string; decision: "approve" | "dismiss"; personaId: string },
): Promise<TagChangeResult> {
  const status = input.decision === "approve" ? "approved" : "dismissed";
  return db.transaction(async (tx) => {
    const reportId = await reportIdFor(tx, input.reference);
    if (reportId === null) return { status: "not_found" };
    const mine = and(eq(tagProposals.reportId, reportId), eq(tagProposals.tagId, input.tagId));

    const [decided] = await tx
      .update(tagProposals)
      .set({ status, decidedBy: input.personaId, decidedAt: sql`now()` })
      .where(and(mine, eq(tagProposals.status, "proposed")))
      .returning({ id: tagProposals.id });
    if (!decided) {
      const [existing] = await tx.select({ status: tagProposals.status }).from(tagProposals).where(mine);
      return existing?.status === status ? { status: "ok" } : { status: "no_proposal" };
    }
    if (input.decision === "approve") {
      await tx
        .insert(reportTags)
        .values({ reportId, tagId: input.tagId, origin: "proposal", addedBy: input.personaId })
        .onConflictDoNothing();
    }
    return { status: "ok" };
  });
}

/**
 * A staff member adds a tag from the seeded list by hand. It needs no
 * proposal and no finished job. Adding a tag AI has proposed approves that
 * proposal. Adding a tag the report already has changes nothing.
 */
export async function addReportTag(
  db: Db,
  input: { reference: string; tagId: string; personaId: string },
): Promise<TagChangeResult> {
  return db.transaction(async (tx) => {
    const reportId = await reportIdFor(tx, input.reference);
    if (reportId === null) return { status: "not_found" };
    const [tag] = await tx.select({ id: tags.id }).from(tags).where(eq(tags.id, input.tagId));
    if (!tag) return { status: "unknown_tag" };

    const [approved] = await tx
      .update(tagProposals)
      .set({ status: "approved", decidedBy: input.personaId, decidedAt: sql`now()` })
      .where(
        and(
          eq(tagProposals.reportId, reportId),
          eq(tagProposals.tagId, input.tagId),
          eq(tagProposals.status, "proposed"),
        ),
      )
      .returning({ id: tagProposals.id });
    await tx
      .insert(reportTags)
      .values({
        reportId,
        tagId: input.tagId,
        origin: approved ? "proposal" : "manual",
        addedBy: input.personaId,
      })
      .onConflictDoNothing();
    return { status: "ok" };
  });
}

/**
 * A staff member removes a tag from a report. If it came from an AI proposal
 * that proposal becomes dismissed, so no later AI run brings it back.
 * Removing a tag the report does not have changes nothing.
 */
export async function removeReportTag(
  db: Db,
  input: { reference: string; tagId: string; personaId: string },
): Promise<TagChangeResult> {
  return db.transaction(async (tx) => {
    const reportId = await reportIdFor(tx, input.reference);
    if (reportId === null) return { status: "not_found" };
    await tx
      .delete(reportTags)
      .where(and(eq(reportTags.reportId, reportId), eq(reportTags.tagId, input.tagId)));
    await tx
      .update(tagProposals)
      .set({ status: "dismissed", decidedBy: input.personaId, decidedAt: sql`now()` })
      .where(
        and(
          eq(tagProposals.reportId, reportId),
          eq(tagProposals.tagId, input.tagId),
          inArray(tagProposals.status, ["proposed", "approved"]),
        ),
      );
    return { status: "ok" };
  });
}

/**
 * Stores what one AI run proposed for a report, as proposals only.
 *
 * Undecided proposals from earlier runs are replaced. Anything a staff member
 * decided stands: an approved or dismissed proposal is never touched, a tag
 * already on the report is not proposed, and a tag outside the seeded list is
 * dropped.
 */
export async function storeTagProposals(
  db: Db,
  input: {
    reportId: string;
    jobId: string;
    /** The evidence version the run read, when the job carried one. */
    evidenceVersion: number | null;
    proposals: { tagId: string; reason: string }[];
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    const known = new Set((await listTags(tx)).map((tag) => tag.id));
    const onReport = new Set(
      (
        await tx
          .select({ tagId: reportTags.tagId })
          .from(reportTags)
          .where(eq(reportTags.reportId, input.reportId))
      ).map((row) => row.tagId),
    );
    const seen = new Set<string>();
    const rows = input.proposals
      .filter(({ tagId }) => {
        if (!known.has(tagId) || onReport.has(tagId) || seen.has(tagId)) return false;
        seen.add(tagId);
        return true;
      })
      .slice(0, MAX_PROPOSALS)
      .map(({ tagId, reason }) => ({
        reportId: input.reportId,
        tagId,
        reason: reason.trim().slice(0, MAX_REASON_CHARS) || "No reason was given.",
        jobId: input.jobId,
        evidenceVersion: input.evidenceVersion,
      }));

    await tx
      .delete(tagProposals)
      .where(and(eq(tagProposals.reportId, input.reportId), eq(tagProposals.status, "proposed")));
    if (rows.length > 0) {
      await tx
        .insert(tagProposals)
        .values(rows)
        .onConflictDoNothing({ target: [tagProposals.reportId, tagProposals.tagId] });
    }
  });
}
