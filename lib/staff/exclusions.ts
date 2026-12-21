import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { groupProposals, reports } from "@/lib/db/schema";
import type { Tx } from "@/lib/jobs/runner";
import type { GroupMatch } from "./types";

/** Hold exactly the unchecked proposals the reviewer saw. Never infer exclusions from absent rows. */
export async function holdExcludedProposals(tx: Tx, excluded: GroupMatch[], personaId: string) {
  if (!excluded.length) return;
  const expected = new Map(excluded.map(({ reference, groupId }) => [reference, groupId]));
  const rows = await tx
    .select({
      id: groupProposals.id,
      reference: reports.reference,
      groupId: groupProposals.groupId,
      status: groupProposals.status,
      version: groupProposals.evidenceVersion,
      current: reports.evidenceVersion,
    })
    .from(reports)
    .innerJoin(groupProposals, eq(groupProposals.reportId, reports.id))
    .where(and(inArray(reports.reference, [...expected.keys()]), isNull(reports.archivedAt)))
    .orderBy(asc(reports.id))
    .for("update");
  if (
    rows.length !== excluded.length ||
    rows.some((row) =>
      row.groupId !== expected.get(row.reference) ||
      (row.status !== "proposed" && row.status !== "held") ||
      (row.status === "proposed" && row.version !== null && row.version !== row.current)
    )
  ) throw new Error("This grouping has changed. Refresh and review the reports again.");

  const pending = rows.filter((row) => row.status === "proposed").map((row) => row.id);
  if (pending.length) {
    await tx.update(groupProposals)
      .set({ status: "held", decidedBy: personaId, decidedAt: sql`now()` })
      .where(inArray(groupProposals.id, pending));
  }
}
