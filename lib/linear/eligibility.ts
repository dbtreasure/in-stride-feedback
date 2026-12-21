// Which work items the product owner is offered for a Linear issue. Pure, and
// usable on the server and in the browser. It only decides what is offered:
// the server decides again, from saved state, before any draft is made.
import type { WorkItem } from "@/lib/kanban/view";
import type { PendingChange } from "@/lib/prioritization/profiles";

/**
 * Which of the reviewed changes can become a Linear issue: placed by hand in
 * Backlog or To do, and not yet linked. A profile's preview is not a
 * placement until it is saved, so it is never offered. Only the changes the
 * owner was shown in Review changes are considered; nothing is added to
 * them, and each carries Review changes' own word on whether the board's
 * filter hides it.
 */
export function handoffKeys(
  items: readonly WorkItem[],
  changes: readonly PendingChange[],
): { key: string; outsideFilter: boolean }[] {
  return changes
    .filter((change) => change.by === "hand" && (change.to === "backlog" || change.to === "to_do"))
    .filter((change) => items.some((item) => item.key === change.key && !item.linear))
    .map((change) => ({ key: change.key, outsideFilter: change.outsideFilter }));
}

/**
 * The work items that can be given a Linear issue as they stand, with no
 * pending change: saved in Backlog or To do, with no draft placement and no
 * linked issue. `visibleKeys` is what the board's filter and search show,
 * when it is filtered.
 */
export function savedHandoffKeys(
  items: readonly WorkItem[],
  visibleKeys?: ReadonlySet<string>,
): { key: string; outsideFilter: boolean }[] {
  return items
    .filter((item) => !item.linear && !item.draft && (item.savedLane === "backlog" || item.savedLane === "to_do"))
    .map((item) => ({ key: item.key, outsideFilter: visibleKeys !== undefined && !visibleKeys.has(item.key) }));
}
