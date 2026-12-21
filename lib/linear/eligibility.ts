// Which work items the product owner is offered for a Linear issue. Pure, and
// usable on the server and in the browser. It only decides what is offered:
// the server decides again, from saved state, before any draft is made.
import type { WorkItem } from "@/lib/kanban/view";

/**
 * Use the board's actual lane, including placements staged by older versions.
 * Pass the original items, never a profile's preview. Flag hidden cards so the
 * selection can identify them before confirmation.
 */
export function savedHandoffKeys(
  items: readonly WorkItem[],
  visibleKeys?: ReadonlySet<string>,
): { key: string; outsideFilter: boolean }[] {
  return items
    .filter((item) => !item.linear && (item.lane === "backlog" || item.lane === "to_do"))
    .map((item) => ({ key: item.key, outsideFilter: visibleKeys !== undefined && !visibleKeys.has(item.key) }));
}
