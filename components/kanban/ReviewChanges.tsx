"use client";

import { useEffect, useRef } from "react";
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

/** Review all proposed profile changes, including cards outside the current filter. */
export function ReviewChanges({
  open,
  changes,
  busy,
  error,
  onSave,
  onDiscard,
  onClose,
}: {
  open: boolean;
  /** The pending changes, as `pendingChanges` lists them. */
  changes: readonly PendingChange[];
  busy: boolean;
  /** Why the last save or discard did not happen, if it did not. */
  error: string | null;
  /** Saves every change listed, inside In Stride. */
  onSave: () => void;
  /** Drops the profile preview. */
  onDiscard: () => void;
  onClose: () => void;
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
  const proposed = [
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
            <small>Prioritization preview</small>
            <button type="button" className="kb-plain" onClick={onClose}>
              Close
            </button>
          </div>
          <h2 id="kb-review-heading">Review changes</h2>
          <p data-testid="review-intro">
            {proposed ? `This preview changes ${proposed}. ` : "No changes. "}
            Applying it updates the board for everyone. It won’t create Linear issues.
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
                {PROFILE_LABEL[change.by]}
              </span>
              <small>{change.reason}</small>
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
              <button
                type="button"
                className="kb-plain"
                disabled={busy || changes.length === 0}
                onClick={onDiscard}
              >
                Discard preview
              </button>
            </span>
            <span className="kb-line" data-testid="review-actions">
              <button
                type="button"
                className="kb-control kb-primary"
                disabled={busy || changes.length === 0}
                onClick={onSave}
              >
                {changes.length === 0
                  ? "Nothing to apply"
                  : `Apply ${plural(changes.length, "change")}`}
              </button>
            </span>
          </div>
        </div>
      )}
    </dialog>
  );
}
