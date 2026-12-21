import type { PlacementLane, RankingProfile } from "@/lib/db/schema";
import type { GroupCounts } from "@/lib/groups/view";
import { sourceTitle, summaryTitle } from "@/lib/reports/title";

/**
 * Where a work item stands, in board order. A work item nobody has placed is
 * in Needs decision. Declined is stored as `not_now` and Done as `completed`.
 * In progress and Done are never chosen on the board: they follow delivery
 * status (the linked Linear issue's).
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

/** The lanes a staff member can put a work item in. */
export const OWNER_LANES = ["needs_decision", "not_now", "backlog", "to_do"] as const;
export type OwnerLane = (typeof OWNER_LANES)[number];

/** The lanes delivery status can set. */
export const DELIVERY_LANES = ["backlog", "to_do", "in_progress", "completed"] as const;
export type DeliveryLane = (typeof DELIVERY_LANES)[number];

export const LANE_LABEL: Record<BoardLane, string> = {
  needs_decision: "Needs decision",
  not_now: "Declined",
  backlog: "Backlog",
  to_do: "To do",
  in_progress: "In progress",
  completed: "Done",
};

/**
 * The board's columns, in order. Urgent is not a stored lane: it holds the
 * work that still needs a decision and is flagged by AI or confirmed urgent.
 */
export const BOARD_COLUMNS = ["urgent", ...BOARD_LANES] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

export const COLUMN_LABEL: Record<BoardColumn, string> = { urgent: "Urgent", ...LANE_LABEL };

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
  /**
   * Staff support, not customer demand: the distinct staff members who voted
   * for the item or any of its reports, each counted once.
   */
  internalUpvotes: number;
  /** True when any of the item's reports is escalated: urgency a staff member confirmed. */
  urgent: boolean;
  /** True when AI flagged the item as potentially urgent and no staff member has settled the flag. */
  aiFlagged?: boolean;
  /** Whether the viewer is among the item's staff supporters. Left out when that is not known. */
  hasVoted?: boolean;
  /** At least one original has yet to be acknowledged by staff. */
  unread?: boolean;
  /** When the item's newest report arrived, as an ISO time. */
  newestAt?: string;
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

/** Whether a work item matches what was typed in the board's search. */
export function matchesQuery(item: WorkItem, query: string): boolean {
  const wanted = query.trim().toLowerCase().replace(/^#/, "");
  if (!wanted) return true;
  const haystack = [
    item.title,
    item.fullTitle,
    // The linked issue as Linear holds it: its identifier and its own title.
    item.linear?.identifier ?? "",
    item.linear?.title ?? "",
    ...item.reports.flatMap((report) => [report.reference, report.firmName ?? "", report.customerName ?? ""]),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(wanted);
}

/** The line beside the board's heading: "6 items · 12 reports". */
export function boardSummary(items: readonly WorkItem[]): string {
  const reports = items.reduce((sum, item) => sum + item.counts.reports, 0);
  return `${plural(items.length, "item")} · ${plural(reports, "report")}`;
}

/** 2 for confirmed urgent, 1 for an AI flag nobody has settled, 0 otherwise. */
export function urgency(item: Pick<WorkItem, "urgent" | "aiFlagged">): 0 | 1 | 2 {
  return item.urgent ? 2 : item.aiFlagged ? 1 : 0;
}

/**
 * The column a work item is drawn in. Flagged or urgent work that still needs
 * a decision is in Urgent; once it is placed, the placement is the decision
 * and the item sits in that lane, still carrying its badge.
 */
export function columnOf(item: Pick<WorkItem, "urgent" | "aiFlagged" | "lane">): BoardColumn {
  return item.lane === "needs_decision" && urgency(item) > 0 ? "urgent" : item.lane;
}

/** Where a card's title leads: the report, or the group's reports, in the Inbox. */
export function detailHref(item: Pick<WorkItem, "kind" | "groupId" | "reports">): string {
  if (item.kind === "group" && item.groupId !== null) {
    return `/inbox?group=${encodeURIComponent(item.groupId)}`;
  }
  return `/inbox/${encodeURIComponent(item.reports[0]?.reference ?? "")}`;
}

export const BOARD_SORTS = ["newest", "votes", "urgency"] as const;
export type BoardSort = (typeof BOARD_SORTS)[number];

export const SORT_LABEL: Record<BoardSort, string> = {
  newest: "Newest",
  votes: "Most votes",
  urgency: "Urgency",
};

export function isBoardSort(value: unknown): value is BoardSort {
  return BOARD_SORTS.some((sort) => sort === value);
}

/**
 * The cards of one column in the order shown. It is a way of looking only: it
 * saves nothing and changes no lane. Ties keep one fixed order: the place a
 * saved prioritization profile gave, then newest first, then the key.
 */
export function sortItems<Item extends WorkItem>(items: readonly Item[], sort: BoardSort): Item[] {
  const rank = (item: WorkItem) => item.ranking?.position ?? Number.MAX_SAFE_INTEGER;
  const settled = (a: WorkItem, b: WorkItem) =>
    rank(a) - rank(b) ||
    (b.newestAt ?? "").localeCompare(a.newestAt ?? "") ||
    a.key.localeCompare(b.key);
  const first = (a: WorkItem, b: WorkItem) =>
    sort === "votes"
      ? b.internalUpvotes - a.internalUpvotes
      : sort === "urgency"
        ? urgency(b) - urgency(a)
        : 0;
  return [...items].sort((a, b) => first(a, b) || settled(a, b));
}
