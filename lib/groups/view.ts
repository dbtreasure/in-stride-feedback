import type {
  FeedbackGroupStatus,
  GroupingOrigin,
  ReportRating,
} from "@/lib/db/schema";
import type { CardJob } from "@/lib/tags/view";

/**
 * What a set of reports amounts to. Reports are counted one by one; firms are
 * counted once however many of their reports are in the set, so a follow-up
 * and its original count their firm once; a report from an unknown sender has
 * no firm and counts for none. Internal upvotes are no part of any of these.
 */
export type GroupCounts = {
  reports: number;
  /** Distinct firms. */
  firms: number;
  /** The current monthly recurring revenue of those distinct firms, summed, in US cents. */
  monthlyRecurringRevenueCents: number;
};

/** The summed monthly recurring revenue of the firms behind a set of reports, each firm once. */
export function summedRevenue(
  reports: readonly { firmId: string | null; monthlyRecurringRevenueCents?: number | null }[],
): number {
  const revenueByFirm = new Map<string, number>();
  for (const report of reports) {
    if (report.firmId !== null) {
      revenueByFirm.set(report.firmId, report.monthlyRecurringRevenueCents ?? 0);
    }
  }
  let cents = 0;
  for (const firm of revenueByFirm.values()) cents += firm;
  return cents;
}

/**
 * Where an original report stands under a group. `proposed`: AI suggested it
 * and nobody has decided. `held`: a staff member kept it out for now. `member`:
 * a staff member put it in the group.
 */
export type ReviewRowState = "proposed" | "held" | "member";

/** One original report, as a row of the group review. */
export type ReviewRow = {
  reference: string;
  customerName: string | null;
  /** Null for an unknown sender: the report counts for no firm. */
  firmId: string | null;
  firmName: string | null;
  rating: ReportRating | null;
  comment: string | null;
  state: ReviewRowState;
  /** Why AI proposed this placement. Null when a staff member placed it by hand. */
  reason: string | null;
  /** The report AI thinks this one duplicates, and why. */
  duplicateOf: { reference: string; reason: string } | null;
};

export type ReviewGroup = {
  id: string;
  title: string;
  /** `proposed` until a staff member approves the group. */
  status: FeedbackGroupStatus;
  /** Written preapproved by the rehearsal seed: proof of nothing. */
  rehearsal: boolean;
  /** Every original report in the group, proposed for it, or held back from it. */
  rows: ReviewRow[];
  /** Of the reports in the group now. Proposed and held reports are not in it. */
  counts: GroupCounts;
};

/** Everything the group review shows. */
export type GroupReview = {
  groups: ReviewGroup[];
  /** Reports that stand alone (`member`) or that AI proposes should (`proposed`). */
  standAlone: ReviewRow[];
  /** Group proposal jobs that have not finished and may still do so. */
  waitingJobs: number;
};

/**
 * What approving the group now would make of it, shown before anything is
 * saved: the reports already in it plus every proposed or held report not
 * ticked off. The firms are a preview of the stored count's rule
 * (lib/reports/firms.ts), applied to the rows on screen: a firm once however
 * many reports it has, and no firm for a report without one.
 */
export function previewCounts(
  rows: readonly ReviewRow[],
  excluded: ReadonlySet<string>,
): { reports: number; firms: number } {
  const included = rows.filter((row) => row.state === "member" || !excluded.has(row.reference));
  const firms = new Set(included.flatMap((row) => (row.firmId === null ? [] : [row.firmId])));
  return { reports: included.length, firms: firms.size };
}

/** The references a triager would hold back if they changed nothing: those already held. */
export function initiallyExcluded(rows: readonly ReviewRow[]): string[] {
  return rows.filter((row) => row.state === "held").map((row) => row.reference);
}

/** "9 reports · 8 firms", with singulars. */
export function countsLabel(counts: { reports: number; firms: number }): string {
  const reports = `${counts.reports} ${counts.reports === 1 ? "report" : "reports"}`;
  const firms = `${counts.firms} ${counts.firms === 1 ? "firm" : "firms"}`;
  return `${reports} · ${firms}`;
}

export const ROW_STATE_LABEL: Record<ReviewRowState, string> = {
  proposed: "Proposed by AI",
  held: "Held for review",
  member: "In the group",
};

/** The grouping section of one report's triage card. */
export type CardGrouping = {
  /** What a staff member decided. Null while nobody has. */
  placement:
    | null
    | {
        /** Null when the report stands alone. */
        group: { id: string; title: string } | null;
        origin: GroupingOrigin;
        decidedBy: string;
      };
  /** AI's undecided or held proposal. Not a placement. */
  proposal: null | {
    /** Null when AI proposes that the report stand alone. */
    group: { id: string; title: string; status: FeedbackGroupStatus } | null;
    reason: string;
    state: "proposed" | "held";
    duplicateOf: { reference: string; reason: string } | null;
  };
  /** Every group the report could be put in by hand. */
  groups: { id: string; title: string; status: FeedbackGroupStatus }[];
  /** The background job that asks AI for the proposal. Null when the report has none. */
  job: CardJob | null;
};

/** One plain sentence on what the group job's state means for the person triaging. */
export function groupJobDetail(job: CardJob | null): string {
  if (job === null) return "AI was not asked for a group proposal on this report. Group it by hand.";
  switch (job.state) {
    case "pending":
      return "AI has not proposed a group yet. You can group the report by hand meanwhile.";
    case "retrying":
      return `Attempt ${job.attempts} of ${job.maxAttempts} did not succeed. It is tried again when the Inbox is next used after the wait. You can group the report by hand meanwhile.`;
    case "failed":
      return `All ${job.maxAttempts} attempts failed. Retry it, or group the report by hand.`;
    case "done":
      return "AI finished its group proposal. Nothing it proposed counts until a staff member approves it.";
  }
}
