import { eq, isNull } from "drizzle-orm";
import { PERSONAS } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import {
  reports,
  reportGroupings,
  groupVotes,
  feedbackGroups,
  internalUpvotes,
  escalations,
} from "@/lib/db/schema";
import { groupKey, reportKey, type BoardViewer } from "@/lib/kanban/view";

type Fact = {
  archived: boolean;
  aiFlagged: boolean;
  voters: string[];
  hasVoted: boolean;
  escalated: boolean;
};
const empty = (): Fact => ({
  archived: false,
  aiFlagged: false,
  voters: [],
  hasVoted: false,
  escalated: false,
});

/** One key per report and per group. Voter IDs are unique, not a sum of child totals. */
export async function staffFacts(db: Db, viewer: BoardViewer): Promise<Map<string, Fact>> {
  const [rows, votes, direct] = await Promise.all([
    db
      .select({
        id: reports.id,
        ref: reports.reference,
        archived: reports.archivedAt,
        ai: reports.potentialUrgency,
        reviewed: reports.urgencyReviewed,
        urgent: escalations.id,
        group: feedbackGroups.id,
      })
      .from(reports)
      .leftJoin(escalations, eq(escalations.reportId, reports.id))
      .leftJoin(reportGroupings, eq(reportGroupings.reportId, reports.id))
      .leftJoin(feedbackGroups, eq(feedbackGroups.id, reportGroupings.groupId))
      .where(isNull(feedbackGroups.dissolvedAt)),
    db.select({ id: internalUpvotes.reportId, voter: internalUpvotes.personaId }).from(internalUpvotes),
    db.select().from(groupVotes),
  ]);
  const me = PERSONAS.find((p) => p.role === viewer)?.id;
  const facts = new Map<string, Fact>();
  const byId = new Map<string, string[]>();
  for (const v of votes) if (v.id) byId.set(v.id, [...(byId.get(v.id) ?? []), v.voter]);
  for (const r of rows) {
    const voters = byId.get(r.id) ?? [];
    const f = {
      archived: !!r.archived,
      aiFlagged: r.ai && !r.reviewed && !r.urgent,
      escalated: !!r.urgent,
      voters,
      hasVoted: voters.some((id) => id === me),
    };
    facts.set(reportKey(r.ref), f);
    if (r.group) {
      const key = groupKey(r.group);
      const g = facts.get(key) ?? { ...empty(), archived: true };
      g.archived &&= f.archived;
      g.aiFlagged ||= f.aiFlagged;
      g.escalated ||= f.escalated;
      g.voters = [...new Set([...g.voters, ...f.voters])];
      facts.set(key, g);
    }
  }
  for (const v of direct) {
    const g = facts.get(groupKey(v.groupId));
    if (!g) continue;
    g.hasVoted ||= v.personaId === me;
    if (!g.voters.includes(v.personaId)) g.voters.push(v.personaId);
  }
  for (const g of facts.values()) if (g.escalated) g.aiFlagged = false;
  return facts;
}
