import { PERSONAS } from "@/lib/access/persona";
import { asc, eq, isNull } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import {
  attorneys,
  feedbackGroups,
  groupNotes,
  personas,
  reports,
  reportGroupings,
  reportTags,
  tags,
  workItemPlacements,
  type PersonaRole,
} from "@/lib/db/schema";
import { listInboxRows } from "@/lib/inbox/rows";
import { getGroupReview } from "@/lib/groups/store";
import { groupKey, reportKey, type BoardLane, type BoardViewer } from "@/lib/kanban/view";
import { linearLinks } from "@/lib/linear/links";
import { staffFacts } from "./board";
import type { StaffData, StaffFacts, StaffGroup } from "./types";

export async function loadStaff(role: PersonaRole): Promise<StaffData> {
  if (role === "attorney") throw new Error("A staff persona is required");
  return staffSnapshot(getDb(), role);
}

export async function staffSnapshot(db: Db, role: BoardViewer): Promise<StaffData> {
  const [rows, facts, review, context, labels, groups, notes, positions, links] = await Promise.all([
    listInboxRows(db),
    staffFacts(db, role),
    getGroupReview(db),
    db
      .select({
        reference: reports.reference,
        customerName: attorneys.name,
        createdAt: reports.createdAt,
        acknowledgedBy: personas.name,
        groupId: reportGroupings.groupId,
      })
      .from(reports)
      .leftJoin(attorneys, eq(attorneys.id, reports.attorneyId))
      .leftJoin(personas, eq(personas.id, reports.acknowledgedBy))
      .leftJoin(reportGroupings, eq(reportGroupings.reportId, reports.id)),
    db
      .select({ reference: reports.reference, label: tags.label })
      .from(reportTags)
      .innerJoin(reports, eq(reports.id, reportTags.reportId))
      .innerJoin(tags, eq(tags.id, reportTags.tagId)),
    db.select().from(feedbackGroups).where(isNull(feedbackGroups.dissolvedAt)),
    db
      .select({ groupId: groupNotes.groupId, author: personas.name, body: groupNotes.body })
      .from(groupNotes)
      .innerJoin(personas, eq(personas.id, groupNotes.personaId))
      .orderBy(asc(groupNotes.createdAt)),
    db
      .select({ placement: workItemPlacements, reference: reports.reference })
      .from(workItemPlacements)
      .leftJoin(reports, eq(workItemPlacements.reportId, reports.id)),
    linearLinks(db, role),
  ]);
  const lanes = new Map<string, BoardLane>();
  for (const { placement: p, reference } of positions) {
    const key = p.groupId ? groupKey(p.groupId) : reportKey(reference!);
    lanes.set(key, p.draftLane ?? p.savedLane ?? "needs_decision");
  }
  const byRef = new Map(context.map((c) => [c.reference, c]));
  const info = (key: string): StaffFacts => ({
    key,
    archived: false,
    aiFlagged: false,
    escalated: false,
    hasVoted: false,
    ...facts.get(key),
    voters: (facts.get(key)?.voters ?? []).map((id) => PERSONAS.find((p) => p.id === id)?.name ?? id),
    lane: lanes.get(key) ?? "needs_decision",
    linear: links.get(key) ?? null,
  });
  const entries = rows.map((row) => {
    const c = byRef.get(row.reference)!;
    const data = info(reportKey(row.reference));
    if (c.groupId) {
      const parent = info(groupKey(c.groupId));
      data.linear ??= parent.linear;
      data.lane = parent.lane;
    }
    return {
      ...row,
      ...c,
      ...data,
      createdAt: c.createdAt.toISOString(),
      needsTriage: !c.acknowledgedBy,
      tags: labels.filter((t) => t.reference === row.reference).map((t) => t.label),
    };
  });
  const activeIds = new Set(groups.map((g) => g.id));
  const approved: StaffGroup[] = groups
    .filter((g) => g.status === "approved")
    .map((g) => ({
      id: g.id,
      title: g.title,
      ...info(groupKey(g.id)),
      references: entries.filter((r) => r.groupId === g.id).map((r) => r.reference),
      notes: notes.filter((n) => n.groupId === g.id).map(({ author, body }) => ({ author, body })),
    }))
    .filter((g) => g.references.length > 0);
  review.groups = review.groups.filter((g) => activeIds.has(g.id) && !facts.get(groupKey(g.id))?.archived);
  return { reports: entries, groups: approved, review };
}
