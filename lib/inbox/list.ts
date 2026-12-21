import type { Db } from "@/lib/db/client";
import { listReports, type ListedReport } from "@/lib/reports/store";
import { escalatedReferences } from "@/lib/triage/internal";

/** A row of the In Stride Inbox. Staff only. */
export interface InboxReport extends ListedReport {
  /**
   * Whether a triager has escalated the report. Only a cue to open its triage
   * card, where the reason is: it sets no priority and moves no row.
   */
  escalated: boolean;
}

/**
 * The Inbox as staff see it: every report exactly as `listReports` gives it,
 * in that order, each marked with whether it is escalated.
 */
export async function listInboxReports(db: Db): Promise<InboxReport[]> {
  const listed = await listReports(db);
  const escalated = await escalatedReferences(
    db,
    listed.map((report) => report.reference),
  );
  return listed.map((report) => ({ ...report, escalated: escalated.has(report.reference) }));
}
