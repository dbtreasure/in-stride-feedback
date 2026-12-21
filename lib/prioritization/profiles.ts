// Prioritization profiles: Reach and Revenue. Pure functions over the work
// items the Kanban already lists, for the server and the browser alike.
//
// A profile orders the work items it may move and proposes a placement for
// each: the first goes to To do, the rest to Backlog in order. It never moves
// an item whose lane follows delivery status, nor one the product owner placed
// by hand. Only distinct firms (Reach) or their summed current monthly
// recurring revenue, each firm once (Revenue), decide the order. Internal
// upvotes and escalation are not demand and are never read here, and there is
// no automated risk ranking.
import type { RankingProfile } from "@/lib/db/schema";
import type { BoardLane, WorkItem } from "@/lib/kanban/view";

// Named here, not imported from the schema, so the browser bundle carries no database code.
export const PROFILES = ["reach", "revenue"] as const satisfies readonly RankingProfile[];
export type Profile = RankingProfile;

export const PROFILE_LABEL: Record<Profile, string> = {
  reach: "Customer reach",
  revenue: "Revenue represented",
};

export function isProfile(value: unknown): value is Profile {
  return PROFILES.some((profile) => profile === value);
}

/** The lanes a profile proposes. A hold in Not now is always the owner's own decision. */
export const PROPOSED_LANES = ["to_do", "backlog"] as const;
export type ProposedLane = (typeof PROPOSED_LANES)[number];

/**
 * Why a preview leaves a work item where it is: its lane follows delivery
 * status, or the product owner placed it by hand (a draft, a hold, or a
 * confirmed lane no profile gave it). Null when a profile may place it.
 */
export type Fixed = "delivery" | "hand";

export function fixedBy(item: WorkItem): Fixed | null {
  if (item.locked) return "delivery";
  // A draft is always the owner's own move, even over a lane a profile gave the item.
  if (item.draft) return "hand";
  if (item.lane !== "needs_decision" && item.ranking === null) return "hand";
  return null;
}

/** One work item's previewed placement. Nothing is saved until it is applied. */
export type Proposal = {
  key: string;
  profile: Profile;
  lane: ProposedLane;
  /** The item's place in the profile's ordering; 1 is first. */
  position: number;
  /** Why it has that position, from the item's own figures: "1st by reach: 8 distinct firms reported this." */
  reason: string;
  /** The figure alone, as a sentence: "8 distinct firms reported this." */
  figure: string;
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function dollars(cents: number): string {
  const amount = cents / 100;
  return `$${amount.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function ordinal(position: number): string {
  const tens = position % 100;
  const suffix =
    tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][position % 10] ?? "th");
  return `${position}${suffix}`;
}

/** What a profile orders by: the larger, the earlier. */
function measure(item: WorkItem, profile: Profile): number {
  return profile === "reach" ? item.counts.firms : item.counts.monthlyRecurringRevenueCents;
}

function basis(item: WorkItem, profile: Profile): string {
  const { firms, monthlyRecurringRevenueCents } = item.counts;
  if (profile === "reach") {
    if (firms === 0) return "no known firm reported this.";
    return firms === 1 ? "1 firm reported this." : `${firms} distinct firms reported this.`;
  }
  if (firms === 0) return "no known firm, so no revenue is represented.";
  return `${plural(firms, "firm")} ${firms === 1 ? "represents" : "represent"} ${dollars(monthlyRecurringRevenueCents)} in monthly recurring revenue.`;
}

/** The work items a profile may move, in its order. Equal items keep the order they came in. */
function ranked(items: readonly WorkItem[], profile: Profile): WorkItem[] {
  return items
    .filter((item) => fixedBy(item) === null)
    .map((item, index) => ({ item, index }))
    .sort((a, b) => measure(b.item, profile) - measure(a.item, profile) || a.index - b.index)
    .map(({ item }) => item);
}

/**
 * The placements a profile proposes for the board as it stands, in the
 * profile's order: the first to To do, the rest to Backlog. Items it may not
 * move are left out.
 */
export function previewProfile(items: readonly WorkItem[], profile: Profile): Proposal[] {
  return ranked(items, profile).map((item, index) => {
    const figure = basis(item, profile);
    return {
      key: item.key,
      profile,
      lane: index === 0 ? "to_do" : "backlog",
      position: index + 1,
      reason: `${ordinal(index + 1)} by ${profile}: ${figure}`,
      figure: figure.charAt(0).toUpperCase() + figure.slice(1),
    };
  });
}

/** The line under a profile's name in the dropdown: what it orders by and what it would put first. */
export function profileSummary(items: readonly WorkItem[], profile: Profile): string {
  const rule =
    profile === "reach"
      ? "Orders work by distinct firms."
      : "Orders work by the monthly recurring revenue of its distinct firms, each firm once.";
  const [first] = ranked(items, profile);
  if (!first) return `${rule} Nothing to order yet.`;
  const figure =
    profile === "reach"
      ? plural(first.counts.firms, "firm")
      : dollars(first.counts.monthlyRecurringRevenueCents);
  return `${rule} First: ${first.title}, ${figure}.`;
}

/** Items a profile did not place come first, as they were; ranked items follow by position. */
function byPosition<T>(items: readonly T[], positionOf: (item: T) => number | null): T[] {
  return items
    .map((item, index) => ({ item, index, position: positionOf(item) }))
    .sort((a, b) => {
      if (a.position === null || b.position === null) {
        if (a.position === null && b.position === null) return a.index - b.index;
        return a.position === null ? -1 : 1;
      }
      return a.position - b.position || a.index - b.index;
    })
    .map(({ item }) => item);
}

/**
 * The order the board lists work items in: those placed by hand first, in the
 * order they came, then those an applied profile placed, by position.
 */
export function inBoardOrder(items: readonly WorkItem[]): WorkItem[] {
  return byPosition(items, (item) => (item.draft ? null : (item.ranking?.position ?? null)));
}

/** A work item as the board shows it under a preview. */
export type ShownItem = WorkItem & {
  /** The previewed placement, when a profile proposes one for this item. */
  proposal: Proposal | null;
  /** Why previews leave this item where it is, if they do. */
  fixed: Fixed | null;
};

/**
 * The board with a preview laid over it: each proposed item is shown in its
 * proposed lane, in the profile's order, behind the items the owner placed by
 * hand. With no proposals this is the saved board in its own order.
 */
export function withPreview(
  items: readonly WorkItem[],
  proposals: readonly Proposal[],
): ShownItem[] {
  const proposalOf = new Map(proposals.map((proposal) => [proposal.key, proposal]));
  const shown = items.map((item): ShownItem => {
    const proposal = proposalOf.get(item.key) ?? null;
    return { ...item, lane: proposal?.lane ?? item.lane, proposal, fixed: fixedBy(item) };
  });
  return byPosition(shown, (item) =>
    item.draft ? null : (item.proposal?.position ?? item.ranking?.position ?? null),
  );
}

/** One change the product owner has staged and not yet saved. */
export type PendingChange = {
  /** The work item's key. */
  key: string;
  kind: WorkItem["kind"];
  title: string;
  counts: WorkItem["counts"];
  /** The lane the item is confirmed in now. */
  from: BoardLane;
  /** The lane it would be saved in. */
  to: BoardLane;
  /** Placed by hand, or proposed by a profile. */
  by: "hand" | Profile;
  /** A profile's reason for the position. Null for a placement made by hand. */
  reason: string | null;
  /** The position a profile gives it. Null for a placement made by hand. */
  position: number | null;
  /** True when any of the item's reports is escalated: the board's urgent cue. */
  urgent: boolean;
  /**
   * True when the board's current filter or search hides this item, so the
   * owner cannot see its card. Always false when no filter was given.
   */
  outsideFilter: boolean;
};

/** "4 items change · 3 are outside the current filter", from the changes themselves. */
export function scopeLabel(changes: readonly PendingChange[]): string {
  const outside = changes.filter((change) => change.outsideFilter).length;
  const all = `${changes.length} ${changes.length === 1 ? "item changes" : "items change"}`;
  if (outside === 0) return all;
  return `${all} · ${outside} ${outside === 1 ? "is" : "are"} outside the current filter`;
}

/**
 * Everything staged on the board and not yet saved: the product owner's draft
 * placements (made by hand), then a preview's placements where they differ
 * from what is saved, in the profile's order.
 *
 * `items` is the whole board as the product owner is shown it
 * (`listWorkItems`), never a filtered part of it; `proposals` is the preview
 * on screen, if any (`previewProfile`); `visibleKeys` is the keys of the items
 * the board's filter and search currently show, when it is filtered. A change
 * to an item not among them is still listed, marked `outsideFilter`.
 */
export function pendingChanges(
  items: readonly WorkItem[],
  proposals: readonly Proposal[] = [],
  visibleKeys?: ReadonlySet<string>,
): PendingChange[] {
  const itemOf = new Map(items.map((item) => [item.key, item]));
  const about = (item: WorkItem) => ({
    key: item.key,
    kind: item.kind,
    title: item.title,
    counts: item.counts,
    from: item.savedLane,
    urgent: item.urgent,
    outsideFilter: visibleKeys !== undefined && !visibleKeys.has(item.key),
  });
  const byHand = items
    .filter((item) => item.draft)
    .map(
      (item): PendingChange => ({
        ...about(item),
        to: item.lane,
        by: "hand",
        reason: null,
        position: null,
      }),
    );
  const byProfile = proposals.flatMap((proposal): PendingChange[] => {
    const item = itemOf.get(proposal.key);
    if (!item || item.draft) return [];
    const same =
      item.savedLane === proposal.lane && item.ranking?.position === proposal.position;
    return same
      ? []
      : [
          {
            ...about(item),
            to: proposal.lane,
            by: proposal.profile,
            reason: proposal.reason,
            position: proposal.position,
          },
        ];
  });
  return [...byHand, ...byProfile];
}
