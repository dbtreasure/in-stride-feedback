"use client";

// TEMPORARY (ticket 12): the board's entry to the Linear handoff until ticket
// 11's ReviewChanges is merged. ReviewChanges then owns the "Review changes"
// button and dialog and mounts <HandoffSelection> in its `handoff` slot;
// delete this file and its one use in Board.tsx at that merge.

import { useEffect, useRef, useState } from "react";
import type { WorkItem } from "@/lib/kanban/view";
import { HandoffSelection } from "./HandoffSelection";

/** The work items that can be handed off: planned by the owner and not yet linked. */
export function handoffKeys(items: readonly WorkItem[]): string[] {
  return items
    .filter((item) => !item.linear && (item.lane === "backlog" || item.lane === "to_do"))
    .map((item) => item.key);
}

export function HandoffEntry({
  items,
  visibleKeys,
}: {
  items: readonly WorkItem[];
  /** The keys of the work items the board's filter and search currently show. */
  visibleKeys: readonly string[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [stage, setStage] = useState<"closed" | "selection" | "drafts">("closed");
  const keys = handoffKeys(items);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (stage === "selection" && !element.open) element.showModal();
    if (stage !== "selection" && element.open) element.close();
  }, [stage]);

  return (
    <>
      <button
        type="button"
        className="kb-control kb-primary"
        data-testid="review-changes"
        disabled={keys.length === 0}
        onClick={() => setStage("selection")}
      >
        {keys.length > 0 ? `Review changes (${keys.length})` : "Review changes"}
      </button>
      <dialog
        ref={dialog}
        className="kb-dialog kb-handoff"
        aria-labelledby="kb-handoff-heading"
        data-testid="handoff-dialog"
        onClose={() => setStage((current) => (current === "selection" ? "closed" : current))}
      >
        <div className="kb-modal">
          <div className="kb-line kb-top">
            <small>Step 1 of 2</small>
            <button type="button" className="kb-plain" onClick={() => setStage("closed")}>
              Close
            </button>
          </div>
          <h2 id="kb-handoff-heading">Review changes</h2>
          <p>
            Choose which issues to create. You’ll review the drafts next. Nothing is sent to Linear until you confirm.
          </p>
          {stage !== "closed" && (
            <HandoffSelection
              items={items}
              keys={keys.map((key) => ({ key, outsideFilter: !visibleKeys.includes(key) }))}
              secondary={
                <button type="button" className="kb-control" onClick={() => setStage("closed")}>
                  Back to board
                </button>
              }
              onDraftsOpen={(open) => setStage(open ? "drafts" : "selection")}
              onDone={() => setStage("closed")}
            />
          )}
        </div>
      </dialog>
    </>
  );
}
