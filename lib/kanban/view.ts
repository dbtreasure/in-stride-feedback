import type { PlacementLane, RankingProfile } from "@/lib/db/schema";
import type { GroupCounts } from "@/lib/groups/view";
import { sourceTitle, summaryTitle } from "@/lib/reports/title";

/**
 * The Kanban's lanes, in board order. A work item nobody has placed is in
 * Needs decision. Backlog and To do are the two kinds of planned work.
 * In progress and Completed are never chosen on the board: they follow
 * delivery status (the linked Linear issue's, from ticket 12).
 */
export const BOARD_LANES = [
  "needs_decision",
  "not_now",
  "backlog",
  "to_do",
  "in_progress",
  "completed",
] as const;
export type BoardLane = (typeof BOARD_LANES)[number];

/** The lanes a product owner can put a work item in. */
export const OWNER_LANES = ["needs_decision", "not_now", "backlog", "to_do"] as const;
export type OwnerLane = (typeof OWNER_LANES)[number];

/** The lanes delivery status can set. */
export const DELIVERY_LANES = ["backlog", "to_do", "in_progress", "completed"] as const;
export type DeliveryLane = (typeof DELIVERY_LANES)[number];

export const LANE_LABEL: Record<BoardLane, string> = {
  needs_decision: "Needs decision",
  not_now: "Not now",
  backlog: "Backlog",
  to_do: "To do",
  in_progress: "In progress",
  completed: "Completed",
};

/**
 * What the product owner's decision does, said on its button: Backlog and To
 * do stage the group or the report as planned work; the other two lanes only
 * save where it sits inside In Stride.
 */
export function decisionLabel(kind: "group" | "report", lane: OwnerLane): string {
  if (lane === "backlog" || lane === "to_do") return `Stage ${kind} for ${LANE_LABEL[lane]}`;
  return `Save in ${LANE_LABEL[lane]} · Internal only`;
}

export function isOwnerLane(value: unknown): value is OwnerLane {
  return OWNER_LANES.some((lane) => lane === value);
}

/** Who is looking at the board. An attorney never is. */
export type BoardViewer = "product_owner" | "triager";

/** One original report behind a work item. */
export type WorkItemReport = {
  reference: string;
  /** Null for an unknown sender: the report counts for no firm. */
  firmName: string | null;
  customerName: string | null;
  /** Whether a triager escalated this report. The reason stays on its triage card. */
  urgent: boolean;
};

/**
 * The Linear issue a work item is linked to, as Linear returned it (ticket
 * 12). Shown to every staff member. Present only once Linear confirmed the
 * issue; never for a draft or a failed attempt.
 */
export type LinearLink = {
  /** Such as CORE-141. */
  identifier: string;
  /** Opens the issue in Linear. */
  url: string;
  /** The issue's status in Linear when last read, in Linear's own words. Null if never read. */
  stateName: string | null;
  /** The issue's title and priority as Linear holds them. Scale: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  title: string;
  priority: number;
  /**
   * The product owner's later edits that Linear does not hold: the issue had
   * already been created when they were made. Shown to the product owner
   * only; null otherwise.
   */
  unapplied: { title: string; priority: number } | null;
};

/**
 * A work item as the board shows it to one viewer: an approved feedback group
 * or a report that stands alone, with its demand figures, its internal
 * upvotes kept apart from them, and where it stands.
 */
export type WorkItem = {
  /** `group:<feedback group id>` or `report:<reference>`. */
  key: string;
  kind: "group" | "report";
  /** The feedback group's id. Null for a report that stands alone. */
  groupId: string | null;
  /** The title the board shows. For a report that stands alone it is a short one. */
  title: string;
  /**
   * The title in full: a group's own title, or a stand-alone report's own
   * wording unshortened. This, never the short one, is offered outside In Stride.
   */
  fullTitle: string;
  /** The original reports, oldest first. */
  reports: WorkItemReport[];
  /** Reports, distinct firms and those firms' revenue. Internal upvotes are no part of them. */
  counts: GroupCounts;
  /** Internal upvotes across the item's triage cards. Staff support, not customer demand. */
  internalUpvotes: number;
  /** True when any of the item's reports is escalated. Only the fact: no reason, no priority. */
  urgent: boolean;
  /** The lane this viewer sees the item in. */
  lane: BoardLane;
  /**
   * True when `lane` is a placement the product owner has not confirmed.
   * Always false for a triager, who is shown the confirmed lane instead.
   */
  draft: boolean;
  /** The confirmed lane every staff member sees. */
  savedLane: BoardLane;
  /** True once delivery status owns the lane: the board cannot move the item. */
  locked: boolean;
  /**
   * The linked Linear issue. Null, or left out, while there is none. A linked
   * item is always `locked`: Linear owns its lane from then on.
   */
  linear?: LinearLink | null;
  /**
   * The place an applied prioritization profile gave the item (1 is first).
   * Null when no profile placed it, or the owner has placed it by hand since.
   */
  ranking: { profile: RankingProfile; position: number } | null;
};

export function groupKey(groupId: string): string {
  return `group:${groupId}`;
}

export function reportKey(reference: string): string {
  return `report:${reference}`;
}

export type WorkItemRef = { kind: "group"; groupId: string } | { kind: "report"; reference: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REFERENCE_PATTERN = /^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/;

/** What a work item key names, or null when it is not a key. */
export function parseWorkItemKey(key: unknown): WorkItemRef | null {
  if (typeof key !== "string") return null;
  if (key.startsWith("group:")) {
    const groupId = key.slice("group:".length);
    return UUID_PATTERN.test(groupId) ? { kind: "group", groupId } : null;
  }
  if (key.startsWith("report:")) {
    const reference = key.slice("report:".length);
    return REFERENCE_PATTERN.test(reference) ? { kind: "report", reference } : null;
  }
  return null;
}


/**
 * The title of a report that stands alone: the start of the attorney's
 * comment, else its task's title, else its reference.
 *
 * The words come from the shared report title (lib/reports/title.ts), so the
 * board, the Inbox and the group review name a report alike.
 */
export function standAloneTitle(report: {
  reference: string;
  taskTitle: string | null;
  comment: string | null;
}): string {
  return summaryTitle(report) ?? `Report ${report.reference}`;
}

/** The same title unshortened: the report's own wording in full, else its reference. */
export function standAloneFullTitle(report: {
  reference: string;
  taskTitle: string | null;
  comment: string | null;
}): string {
  return sourceTitle(report) ?? `Report ${report.reference}`;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "9 reports · 8 firms", with singulars. */
export function demandLabel(counts: GroupCounts): string {
  return `${plural(counts.reports, "report")} · ${plural(counts.firms, "firm")}`;
}

/** "$4,000 MRR": the current monthly recurring revenue of the item's distinct firms. */
export function revenueLabel(counts: GroupCounts): string {
  const dollars = counts.monthlyRecurringRevenueCents / 100;
  const text = dollars.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(dollars) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `$${text} MRR`;
}

export function upvotesLabel(tally: number): string {
  return plural(tally, "internal upvote");
}

/** What the card says about where the item came from or how it was placed. */
export function originLabel(item: WorkItem): string {
  if (item.draft) return "Draft · Only you see this";
  if (item.lane === "not_now") return "Saved internally";
  return item.kind === "group" ? "Feedback group" : "Single report";
}

/** Whether a work item matches what was typed in the board's search. */
export function matchesQuery(item: WorkItem, query: string): boolean {
  const wanted = query.trim().toLowerCase().replace(/^#/, "");
  if (!wanted) return true;
  const haystack = [
    item.title,
    // The linked issue as Linear holds it: its identifier and its own title.
    item.linear?.identifier ?? "",
    item.linear?.title ?? "",
    ...item.reports.flatMap((report) => [report.reference, report.firmName ?? "", report.customerName ?? ""]),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(wanted);
}

/** The line under the board's heading. */
export function boardSummary(items: readonly WorkItem[], viewer: BoardViewer): string {
  if (viewer === "triager") {
    const reports = items.reduce((sum, item) => sum + item.counts.reports, 0);
    const groups = items.filter((item) => item.kind === "group").length;
    return `${plural(reports, "report")} · ${plural(groups, "approved group")}`;
  }
  const waiting = items.filter((item) => item.lane === "needs_decision").length;
  const held = items.filter((item) => item.lane === "not_now").length;
  const drafts = items.filter((item) => item.draft).length;
  const linked = items.filter((item) => item.linear).length;
  return [
    `${waiting} awaiting a decision`,
    held > 0 ? `${held} saved internally` : "",
    drafts > 0 ? plural(drafts, "draft") : "",
    linked > 0 ? `${linked} linked` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
