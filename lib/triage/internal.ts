import { and, asc, count, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import {
  escalations,
  internalComments,
  internalUpvotes,
  personas,
  reports,
} from "@/lib/db/schema";
import type { InternalView } from "./card-view";

/**
 * Internal comments, internal upvotes and escalation on a triage card (see
 * GLOSSARY.md). For staff only: the caller checks the role first, and nothing
 * here is ever read by an attorney's route.
 *
 * All of it lives in tables of its own. Nothing in this module writes to
 * `reports`, so no report count, firm count, revenue or ordering can move.
 */

/** A staff persona acting on the triage card of the report with this reference. */
export interface OnCard {
  reference: string;
  /** A seeded staff persona's id. */
  personaId: string;
}

export type InternalResult =
  | { status: "ok"; internal: InternalView }
  | { status: "not_found" };

export type EscalateResult =
  | InternalResult
  /** The card was escalated before; that request stands as it was made. */
  | { status: "already_escalated"; internal: InternalView };

async function reportIdFor(db: Db, reference: string): Promise<string | null> {
  const [report] = await db
    .select({ id: reports.id })
    .from(reports)
    .where(eq(reports.reference, reference));
  return report?.id ?? null;
}

/** The internal material on one report's triage card. */
export async function getInternal(db: Db, reportId: string): Promise<InternalView> {
  const [comments, voters, [escalation]] = await Promise.all([
    db
      .select({
        id: internalComments.id,
        authorName: personas.name,
        authorRole: personas.role,
        body: internalComments.body,
        createdAt: internalComments.createdAt,
      })
      .from(internalComments)
      .innerJoin(personas, eq(personas.id, internalComments.personaId))
      .where(eq(internalComments.reportId, reportId))
      .orderBy(asc(internalComments.position)),
    db
      .select({ personaId: personas.id, name: personas.name })
      .from(internalUpvotes)
      .innerJoin(personas, eq(personas.id, internalUpvotes.personaId))
      .where(eq(internalUpvotes.reportId, reportId))
      .orderBy(asc(internalUpvotes.createdAt), asc(internalUpvotes.id)),
    db
      .select({
        requestedBy: personas.name,
        reason: escalations.reason,
        createdAt: escalations.createdAt,
      })
      .from(escalations)
      .innerJoin(personas, eq(personas.id, escalations.requestedBy))
      .where(eq(escalations.reportId, reportId)),
  ]);

  return {
    comments: comments.map((comment) => ({
      ...comment,
      createdAt: comment.createdAt.toISOString(),
    })),
    upvotes: { tally: voters.length, voters },
    escalation: escalation
      ? { ...escalation, createdAt: escalation.createdAt.toISOString() }
      : null,
  };
}

/** Adds an internal comment to the card's thread. */
export async function addInternalComment(
  db: Db,
  input: OnCard & { body: string },
): Promise<InternalResult> {
  const reportId = await reportIdFor(db, input.reference);
  if (reportId === null) return { status: "not_found" };
  await db
    .insert(internalComments)
    .values({ reportId, personaId: input.personaId, body: input.body });
  return { status: "ok", internal: await getInternal(db, reportId) };
}

/** Adds the persona's internal upvote. Adding it again changes nothing. */
export async function addInternalUpvote(db: Db, input: OnCard): Promise<InternalResult> {
  const reportId = await reportIdFor(db, input.reference);
  if (reportId === null) return { status: "not_found" };
  await db
    .insert(internalUpvotes)
    .values({ reportId, personaId: input.personaId })
    .onConflictDoNothing();
  return { status: "ok", internal: await getInternal(db, reportId) };
}

/** Takes the persona's own internal upvote back, if it is there. */
export async function removeInternalUpvote(db: Db, input: OnCard): Promise<InternalResult> {
  const reportId = await reportIdFor(db, input.reference);
  if (reportId === null) return { status: "not_found" };
  await db
    .delete(internalUpvotes)
    .where(
      and(
        eq(internalUpvotes.reportId, reportId),
        eq(internalUpvotes.personaId, input.personaId),
      ),
    );
  return { status: "ok", internal: await getInternal(db, reportId) };
}

/**
 * Records a triager's escalation: who asked and why. It sets no priority; the
 * product owner decides that. A card is escalated once.
 */
export async function escalate(
  db: Db,
  input: OnCard & { reason: string },
): Promise<EscalateResult> {
  const reportId = await reportIdFor(db, input.reference);
  if (reportId === null) return { status: "not_found" };
  const made = await db
    .insert(escalations)
    .values({ reportId, requestedBy: input.personaId, reason: input.reason })
    .onConflictDoNothing()
    .returning({ id: escalations.id });
  return {
    status: made.length > 0 ? "ok" : "already_escalated",
    internal: await getInternal(db, reportId),
  };
}

/**
 * The internal upvote tally of each given report, by reference, for the
 * Kanban board. Every reference asked for is in the answer; a report nobody
 * upvoted, or a reference no report has, counts zero. Staff only.
 */
export async function internalUpvoteTallies(
  db: Db,
  references: readonly string[],
): Promise<Map<string, number>> {
  const tallies = new Map(references.map((reference) => [reference, 0]));
  if (tallies.size === 0) return tallies;
  const rows = await db
    .select({ reference: reports.reference, tally: count(internalUpvotes.id) })
    .from(internalUpvotes)
    .innerJoin(reports, eq(reports.id, internalUpvotes.reportId))
    .where(inArray(reports.reference, [...tallies.keys()]))
    .groupBy(reports.reference);
  for (const row of rows) tallies.set(row.reference, row.tally);
  return tallies;
}

/**
 * Which of the given reports are escalated, by reference, for the Inbox list
 * and the Kanban board. Only the fact of the escalation: who asked and why
 * stay on the triage card. A reference no report has is never in the answer.
 * Staff only.
 */
export async function escalatedReferences(
  db: Db,
  references: readonly string[],
): Promise<Set<string>> {
  if (references.length === 0) return new Set();
  const rows = await db
    .select({ reference: reports.reference })
    .from(escalations)
    .innerJoin(reports, eq(reports.id, escalations.reportId))
    .where(inArray(reports.reference, [...new Set(references)]));
  return new Set(rows.map((row) => row.reference));
}

/** The internal upvote tally of one report. */
export async function internalUpvoteTally(db: Db, reference: string): Promise<number> {
  return (await internalUpvoteTallies(db, [reference])).get(reference) ?? 0;
}
