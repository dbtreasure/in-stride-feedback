import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { STAFF_ROLES, type Persona } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import {
  reports,
  reportGroupings,
  feedbackGroups,
  escalations,
  groupVotes,
  groupNotes,
  internalComments,
  internalUpvotes,
} from "@/lib/db/schema";
import { MAX_GROUP_TITLE_CHARS } from "@/lib/groups/store";
import { OWNER_LANES, parseWorkItemKey } from "@/lib/kanban/view";
import { placeWorkItem } from "@/lib/kanban/store";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";
import { MAX_ESCALATION_REASON_CHARS, MAX_INTERNAL_COMMENT_CHARS } from "@/lib/triage/internal-rules";
import { mutateGrouping, splitReport } from "./grouping";
import type { StaffAction } from "./types";

const reference = z.string().regex(REFERENCE_PATTERN);
const references = z.array(reference).min(1).max(500);
const matches = z.array(z.strictObject({ reference, groupId: z.uuid() })).max(500);
const key = z
  .string()
  .max(80)
  .refine((s) => !!parseWorkItemKey(s));
export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("read"), reference, read: z.boolean() }),
  z.strictObject({ type: z.literal("archive"), references, archived: z.boolean() }),
  z.strictObject({
    type: z.literal("group"),
    references: references.min(2),
    title: z.string().trim().min(1).max(MAX_GROUP_TITLE_CHARS),
    groupId: z.uuid().optional(),
    excluded: matches.optional(),
  }),
  z.strictObject({ type: z.literal("split"), reference }),
  z.strictObject({
    type: z.literal("assign"),
    assignments: matches.min(1),
    excluded: matches.optional(),
  }),
  z.strictObject({ type: z.literal("vote"), key, voted: z.boolean() }),
  z.strictObject({
    type: z.literal("urgency"),
    key,
    urgent: z.boolean(),
    reason: z.string().trim().max(MAX_ESCALATION_REASON_CHARS).optional(),
  }),
  z.strictObject({ type: z.literal("stage"), key, lane: z.enum([...OWNER_LANES, "urgent"]) }),
  z.strictObject({
    type: z.literal("note"),
    key,
    body: z.string().trim().min(1).max(MAX_INTERNAL_COMMENT_CHARS),
  }),
]);
const stale = () => new Error("Report changed");

async function archive(db: Db, actor: Persona, refs: string[], archived: boolean) {
  await db.transaction(async (tx) => {
    const selected = await tx
      .select({ id: reports.id, ref: reports.reference, archived: reports.archivedAt })
      .from(reports)
      .where(inArray(reports.reference, refs))
      .orderBy(asc(reports.id))
      .for("update");
    if (selected.length !== refs.length) throw stale();
    const ids = selected.filter((r) => !!r.archived !== archived).map((r) => r.id);
    if (!ids.length) return;
    const placements = await tx.select().from(reportGroupings).where(inArray(reportGroupings.reportId, ids));
    for (const id of new Set(placements.map((r) => r.groupId))) {
      if (!id) continue;
      const members = await tx.select().from(reportGroupings).where(eq(reportGroupings.groupId, id));
      if (members.every((m) => ids.includes(m.reportId))) continue;
      if (!archived) throw stale();
      for (const member of members) {
        const row = selected.find((r) => r.id === member.reportId);
        if (row) await splitReport(tx, actor, row.ref);
      }
    }
    await tx
      .update(reports)
      .set({ archivedAt: archived ? sql`now()` : null, updatedAt: sql`now()` })
      .where(inArray(reports.id, ids));
  });
}

export async function applyStaffAction(db: Db, actor: Persona, action: StaffAction): Promise<void> {
  if (!STAFF_ROLES.includes(actor.role)) throw stale();
  switch (action.type) {
    case "group":
    case "assign":
    case "split":
      return mutateGrouping(db, actor, action);
    case "archive":
      return archive(db, actor, action.references, action.archived);
    case "read": {
      const [result] = await db
        .update(reports)
        .set({
          acknowledgedBy: action.read ? sql`coalesce(${reports.acknowledgedBy}, ${actor.id})` : null,
          acknowledgedAt: action.read ? sql`coalesce(${reports.acknowledgedAt},now())` : null,
        })
        .where(eq(reports.reference, action.reference))
        .returning({ id: reports.id });
      if (!result) throw stale();
      return;
    }
  }
  const ref = parseWorkItemKey(action.key);
  if (!ref) throw stale();
  const personaId = actor.id;
  await db.transaction(async (tx) => {
    const targets = await tx
      .select({ id: reports.id, flag: reports.potentialUrgency })
      .from(reports)
      .leftJoin(reportGroupings, eq(reportGroupings.reportId, reports.id))
      .leftJoin(feedbackGroups, eq(feedbackGroups.id, reportGroupings.groupId))
      .where(
        and(
          isNull(reports.archivedAt),
          ref.kind === "report"
            ? eq(reports.reference, ref.reference)
            : and(
                eq(feedbackGroups.id, ref.groupId),
                isNull(feedbackGroups.dissolvedAt),
                eq(feedbackGroups.status, "approved")
              )
        )
      )
      .orderBy(asc(reports.id))
      .for("update", { of: reports });
    if (!targets.length) throw stale();
    const reportId = targets[0]!.id;
    if (action.type === "note") {
      if (ref.kind === "group")
        await tx.insert(groupNotes).values({ groupId: ref.groupId, personaId, body: action.body });
      else await tx.insert(internalComments).values({ reportId, personaId, body: action.body });
    } else if (action.type === "vote") {
      if (ref.kind === "group") {
        if (action.voted)
          await tx.insert(groupVotes).values({ groupId: ref.groupId, personaId }).onConflictDoNothing();
        else
          await tx
            .delete(groupVotes)
            .where(and(eq(groupVotes.groupId, ref.groupId), eq(groupVotes.personaId, personaId)));
      } else {
        if (action.voted)
          await tx.insert(internalUpvotes).values({ reportId, personaId }).onConflictDoNothing();
        else
          await tx
            .delete(internalUpvotes)
            .where(and(eq(internalUpvotes.reportId, reportId), eq(internalUpvotes.personaId, personaId)));
      }
    } else {
      const ids = targets.map((t) => t.id);
      if (action.type === "stage") {
        const lane = action.lane === "urgent" ? "needs_decision" : action.lane;
        const result = await placeWorkItem(tx, { key: action.key, lane, personaId });
        if (result.status !== "ok") throw stale();
      }
      const urgent = action.type === "stage" ? action.lane === "urgent" : action.urgent;
      await tx
        .update(reports)
        .set({ urgencyReviewed: true, potentialUrgency: false })
        .where(inArray(reports.id, ids));
      if (urgent) {
        const flagged = targets.filter((t) => t.flag);
        const selected = flagged.length ? flagged : [targets[0]!];
        const reason = (action.type === "urgency" && action.reason) || "Marked urgent by staff";
        await tx
          .insert(escalations)
          .values(selected.map((t) => ({ reportId: t.id, requestedBy: personaId, reason })))
          .onConflictDoNothing();
      } else await tx.delete(escalations).where(inArray(escalations.reportId, ids));
    }
  });
}
