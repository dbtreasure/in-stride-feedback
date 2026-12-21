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
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
import { STAFF_TAG_DESCRIPTION, normalizeTagLabel, staffTagId, tagLabelKey } from "./label";
import { cardJob, type CardTagging } from "./view";

/** At most this many proposals are kept from one AI answer. */
export const MAX_PROPOSALS = 5;
const MAX_REASON_CHARS = 500;

/** Tags staff make are placed from here on, after any seeded list. */
const FIRST_STAFF_TAG_POSITION = 1000;

/**
 * The tag list, in the order staff see it: the seeded tags, then the tags
 * staff made, oldest first.
 */
export async function listTags(db: Db | Tx): Promise<Tag[]> {
  return db.select().from(tags).orderBy(asc(tags.position), asc(tags.label));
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
  /** The tag is not in the tag list. */
  | { status: "unknown_tag" }
  /** The typed label is empty, too long or not plain visible text. */
  | { status: "invalid_label" }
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
 * Puts a tag of the tag list on a report for a staff member. If AI has an
 * undecided proposal of it, that proposal becomes approved. A tag the report
 * already has is left as it is.
 */
async function applyTag(tx: Tx, reportId: string, tagId: string, personaId: string): Promise<void> {
  const [approved] = await tx
    .update(tagProposals)
    .set({ status: "approved", decidedBy: personaId, decidedAt: sql`now()` })
    .where(
      and(
        eq(tagProposals.reportId, reportId),
        eq(tagProposals.tagId, tagId),
        eq(tagProposals.status, "proposed"),
      ),
    )
    .returning({ id: tagProposals.id });
  await tx
    .insert(reportTags)
    .values({ reportId, tagId, origin: approved ? "proposal" : "manual", addedBy: personaId })
    .onConflictDoNothing();
}

/**
 * A staff member adds a tag from the tag list by hand. It needs no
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
    await applyTag(tx, reportId, tag.id, input.personaId);
    return { status: "ok" };
  });
}

/**
 * A staff member types a tag's label and adds it by hand. The tag that
 * already has that label is used, whatever the case and spacing typed, and
 * keeps its own label; otherwise the tag is made and joins the tag list for
 * every report. Repeating it changes nothing, and staff typing the same
 * label at the same moment end with one tag: its id comes from the label
 * alone (see `staffTagId`), so the primary key lets only one of them make it.
 *
 * No tag is made for an unknown report or an unacceptable label.
 */
export async function addReportTagByLabel(
  db: Db,
  input: { reference: string; label: unknown; personaId: string },
): Promise<TagChangeResult> {
  const label = normalizeTagLabel(input.label);
  if (label === null) return { status: "invalid_label" };
  const key = tagLabelKey(label);

  return db.transaction(async (tx) => {
    const reportId = await reportIdFor(tx, input.reference);
    if (reportId === null) return { status: "not_found" };

    // The list is small, and comparing here keeps one rule for "same label".
    const withLabel = async () => (await listTags(tx)).find((tag) => tagLabelKey(tag.label) === key);
    let tag = await withLabel();
    if (!tag) {
      // Waits for anyone making the same tag right now, then finds theirs.
      await tx
        .insert(tags)
        .values({
          id: staffTagId(label),
          label,
          description: STAFF_TAG_DESCRIPTION,
          position: sql<number>`(select greatest(coalesce(max(${tags.position}), -1) + 1, ${FIRST_STAFF_TAG_POSITION}) from ${tags})`,
        })
        .onConflictDoNothing();
      tag = await withLabel();
      if (!tag) throw new Error("A tag could not be made for this label.");
    }
    await applyTag(tx, reportId, tag.id, input.personaId);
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
  db: Db | Tx,
  input: {
    reportId: string;
    jobId: string;
    /** The evidence version the run read. */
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
