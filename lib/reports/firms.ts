// Server only. How many firms are behind a set of reports.
import { countDistinct, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { reports } from "@/lib/db/schema";
import type { Tx } from "@/lib/jobs/runner";

/**
 * The number of distinct firms among the given reports. This is the one rule
 * for every firm count: a firm with several reports, such as an original and
 * its follow-up, is counted once, and a report attributed to no firm, such as
 * an unknown sender's, adds nothing.
 */
export async function countDistinctFirms(db: Db | Tx, reportIds: readonly string[]): Promise<number> {
  if (reportIds.length === 0) return 0;
  const [row] = await db
    .select({ firms: countDistinct(reports.firmId) })
    .from(reports)
    .where(inArray(reports.id, [...reportIds]));
  return row?.firms ?? 0;
}
