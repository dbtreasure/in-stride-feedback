"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { LANE_LABEL, demandLabel } from "@/lib/kanban/view";
import { PROFILE_LABEL, scopeLabel, type PendingChange } from "@/lib/prioritization/profiles";

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "Feedback group" or "Single report": what kind of work item a change places. */
const KIND_LABEL: Record<PendingChange["kind"], string> = {
  group: "Feedback group",
  report: "Single report",
};

/** The urgent cue, as the board's cards and Review changes both show it. Only the fact, never the reason. */
export function UrgentCue({ testId }: { testId: string }) {
  return (
    <span className="kb-pill" data-testid={testId} title="Urgent review requested">
      Urgent review
    </span>
  );
}

/** What a further step on the reviewed changes is given. */
export type ReviewedChanges = {
  /** The keys of the work items listed in Review changes: exactly what the owner has been shown. */
  keys: readonly string[];
  /** The same changes in full, in the order listed. */
  changes: readonly PendingChange[];
  /** Closes Review changes. */
  close: () => void;
};

/**
 * Review changes: the product owner's pending changes in one place, before
 * anything is saved. Each row is one work item, where it goes, and whether a
 * prioritization profile proposed that (with its reason) or the owner placed
 * it by hand. Saving here saves inside In Stride only.
 *
 * Every pending change is listed, including one to a work item the board's
 * filter or search is hiding: that row says so, and the line above the list
 * counts them, so nothing is saved that was not shown here.
 *
 * `handoff` is the slot for a further step on the same changes (the Linear
 * handoff mounts its "Create N Linear issues" action here). It is called with
 * the keys of the work items listed, which is exactly what the owner has seen,
 * and what it returns is drawn in the dialog's action bar before the save
 * action. A step mounted here must act on those keys only. This component has
 * no Linear behaviour of its own and shows nothing there when the slot is
 * empty.
 */
export function ReviewChanges({
  open,
  changes,
  busy,
  error,
  onSave,
  onDiscard,
  onClose,
  handoff,
}: {
  open: boolean;
  /** The pending changes, as `pendingChanges` lists them. */
  changes: readonly PendingChange[];
  busy: boolean;
  /** Why the last save or discard did not happen, if it did not. */
  error: string | null;
  /** Saves every change listed, inside In Stride. */
  onSave: () => void;
  /** Drops every change listed: the preview and the drafts. */
  onDiscard: () => void;
  onClose: () => void;
  /** A further step on the changes listed, drawn in the action bar. */
  handoff?: (reviewed: ReviewedChanges) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      element.scrollTop = 0;
    }
    if (!open && element.open) element.close();
  }, [open]);

  const groups = changes.filter((change) => change.kind === "group").length;
  const reports = changes.length - groups;
  const staged = [
    groups > 0 ? plural(groups, "feedback group") : "",
    reports > 0 ? plural(reports, "single report") : "",
  ]
    .filter(Boolean)
    .join(" and ");

  return (
    <dialog
      ref={dialog}
      className="kb-dialog kb-review"
      aria-labelledby="kb-review-heading"
      data-testid="review-changes"
      onClose={onClose}
    >
      {open && (
        <div className="kb-modal">
          <div className="kb-line kb-top">
            <small>In Stride · Not saved yet</small>
            <button type="button" className="kb-plain" onClick={onClose}>
              Close
            </button>
          </div>
          <h2 id="kb-review-heading">Review changes</h2>
          <p data-testid="review-intro">
            {staged ? `${staged} staged. ` : "Nothing is staged. "}
            Saving keeps these placements in In Stride, where triage and product staff see them.
            Nothing is sent to customers or to any other service.
          </p>
          {changes.length > 0 && (
            <p className="kb-scope" data-testid="review-scope">
              {scopeLabel(changes)}
            </p>
          )}
          {changes.some((change) => change.urgent) && (
            <p className="kb-urgent-count" data-testid="review-urgent-count">
              <UrgentCue testId="review-urgent-count-cue" />{" "}
              {changes.filter((change) => change.urgent).length} urgent among these
            </p>
          )}
          {changes.map((change) => (
            <div
              key={change.key}
              className="kb-decision kb-sep"
              data-testid="pending-change"
              data-key={change.key}
              data-by={change.by}
              data-to={change.to}
              data-outside={change.outsideFilter ? "true" : undefined}
            >
              <b>{change.title}</b>
              {change.urgent && <UrgentCue testId="pending-change-urgent" />}
              <small>
                {KIND_LABEL[change.kind]} · {demandLabel(change.counts)}
              </small>
              <span className="kb-noissue">
                {LANE_LABEL[change.from]} → {LANE_LABEL[change.to]} ·{" "}
                {change.by === "hand" ? "Placed by hand" : PROFILE_LABEL[change.by]}
              </span>
              {change.reason !== null && <small>{change.reason}</small>}
              {change.outsideFilter && (
                <small className="kb-outside" data-testid="pending-change-outside">
                  Outside the current filter: its card is hidden on the board.
                </small>
              )}
            </div>
          ))}
          {error && (
            <p className="kb-error" role="alert">
              {error}
            </p>
          )}
          <div className="kb-foot kb-editbar">
            <span className="kb-line">
              <button type="button" className="kb-control" onClick={onClose}>
                Back to board
              </button>
              <button
                type="button"
                className="kb-plain"
                disabled={busy || changes.length === 0}
                onClick={onDiscard}
              >
                Discard changes
              </button>
            </span>
            <span className="kb-line" data-testid="review-actions">
              {handoff?.({ keys: changes.map((change) => change.key), changes, close: onClose })}
              <button
                type="button"
                className="kb-control kb-primary"
                disabled={busy || changes.length === 0}
                onClick={onSave}
              >
                {changes.length === 0
                  ? "Nothing to save"
                  : `Save ${plural(changes.length, "change")} internally`}
              </button>
            </span>
          </div>
        </div>
      )}
    </dialog>
  );
}
