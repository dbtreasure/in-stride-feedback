"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LANE_LABEL, type WorkItem } from "@/lib/kanban/view";
import { handoffKeys } from "@/lib/linear/eligibility";
import type { ReviewedChanges } from "./ReviewChanges";
import { HandoffDrafts, type HandoffLinear } from "./HandoffDrafts";
import type { DraftView } from "@/lib/linear/handoff";

/** A work item to hand off: its key, or its key with whether the board's current filter or search hides it. */
export type HandoffKey = string | { key: string; outsideFilter?: boolean };

export interface HandoffSelectionProps {
  /** The board's work items, for each key's title, planned lane and reports. */
  items: readonly WorkItem[];
  /**
   * The work items to hand off: staged for Backlog or To do and not yet
   * linked. Every one is listed by title, and only these are ever submitted.
   * One the board is not showing is passed with `outsideFilter: true`, so it
   * is marked and counted rather than entering a submission unseen.
   */
  keys: readonly HandoffKey[];
  /** Placed left of "Create N Linear issues", such as the host's "Back to board". */
  secondary?: ReactNode;
  /** Told when the drafts dialog opens over the selection and when it gives way to it again, so a host dialog can step aside. */
  onDraftsOpen?: (open: boolean) => void;
  /** Called when the owner leaves the handoff from the drafts or the confirmation: the host closes. */
  onDone?: () => void;
}

const issues = (count: number) => `${count} Linear issue${count === 1 ? "" : "s"}`;

/** What stands behind a work item, said plainly: a group of reports or one report. */
function sourceLabel(item: WorkItem): string {
  return item.kind === "group"
    ? `Feedback group · ${item.counts.reports} report${item.counts.reports === 1 ? "" : "s"}`
    : "Single report";
}

/**
 * Step 1 of the Linear handoff: which staged work items get an issue. It
 * creates nothing and sends nothing to Linear. "Create N Linear issues" only
 * opens the drafts, saved in In Stride, for review; creating happens there,
 * on "Confirm & create".
 *
 * It has no frame of its own: mount it inside a dialog's body.
 */
export function HandoffSelection({ items, keys, secondary, onDraftsOpen, onDone }: HandoffSelectionProps) {
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafting, setDrafting] = useState<{ drafts: DraftView[]; linear: HandoffLinear } | null>(null);

  // The drafts dialog is drawn under the board's own element, not inside a
  // host dialog that steps aside while it is open.
  useEffect(() => {
    setHost(root.current?.closest<HTMLElement>(".kb") ?? document.body);
  }, []);

  const outside = new Set(
    keys.flatMap((entry) => (typeof entry !== "string" && entry.outsideFilter ? [entry.key] : [])),
  );
  const offered = [...new Set(keys.map((entry) => (typeof entry === "string" ? entry : entry.key)))].flatMap((key) => {
    const item = items.find((candidate) => candidate.key === key);
    return item && !item.linear ? [item] : [];
  });
  const chosen = offered.filter((item) => !excluded.has(item.key));
  const chosenOutside = chosen.filter((item) => outside.has(item.key)).length;

  async function prepare() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/kanban/handoff/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: chosen.map((item) => item.key) }),
      });
      const answer = (await response.json().catch(() => null)) as {
        drafts?: DraftView[];
        linear?: HandoffLinear;
        error?: { message?: string };
      } | null;
      if (!response.ok || !answer?.drafts || !answer.linear) {
        setError(answer?.error?.message ?? "The drafts could not be prepared right now. Nothing was sent to Linear.");
        return;
      }
      const open = answer.drafts.filter((draft) => draft.status !== "linked");
      if (open.length === 0) {
        setError("These work items can no longer be handed off. Reload the board to see where they stand.");
        router.refresh();
        return;
      }
      setDrafting({ drafts: open, linear: answer.linear });
      onDraftsOpen?.(true);
    } catch {
      setError("The drafts could not be prepared right now. Nothing was sent to Linear.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kb-handoff-selection" ref={root} data-testid="handoff-selection">
      {offered.map((item) => (
        <label
          key={item.key}
          className="kb-summary kb-sep"
          data-key={item.key}
          data-outside-filter={outside.has(item.key) ? "true" : undefined}
        >
          <input
            type="checkbox"
            checked={!excluded.has(item.key)}
            onChange={(event) => {
              const next = new Set(excluded);
              if (event.target.checked) next.delete(item.key);
              else next.add(item.key);
              setExcluded(next);
            }}
          />
          <span>
            <b>{item.title}</b>
            <br />
            <small>
              New Linear issue · {LANE_LABEL[item.lane]} · {sourceLabel(item)}
            </small>
            {(item.urgent || outside.has(item.key)) && (
              <span className="kb-summary-cues">
                {item.urgent && (
                  <span className="kb-pill" data-testid="handoff-urgent" title="Urgent review requested">
                    Urgent review
                  </span>
                )}
                {outside.has(item.key) && (
                  <span className="kb-outside" data-testid="handoff-outside">
                    Outside the current filter · not shown on the board
                  </span>
                )}
              </span>
            )}
          </span>
        </label>
      ))}
      {offered.length === 0 && (
        <p className="kb-sep kb-dim">No work item is staged for Backlog or To do. Nothing would be created.</p>
      )}
      {offered.length > 0 && (
        <p className="kb-sep kb-handoff-count" data-testid="handoff-count" aria-live="polite">
          {chosen.length} issue{chosen.length === 1 ? "" : "s"}
          {chosenOutside > 0 ? ` · ${chosenOutside} outside the current filter` : ""}
          {outside.size > 0 && chosenOutside === 0 ? " · none outside the current filter" : ""}
        </p>
      )}
      {error && (
        <p className="kb-error" role="alert">
          {error}
        </p>
      )}
      <div className="kb-foot kb-editbar">
        {secondary ?? <span />}
        <button
          type="button"
          className="kb-control kb-primary"
          disabled={busy || chosen.length === 0}
          onClick={() => void prepare()}
        >
          {chosen.length === 0 ? "No issues selected" : `Create ${issues(chosen.length)} →`}
        </button>
      </div>
      <small className="kb-handoff-note">
        Next you review each draft. Nothing is created in Linear until you choose Confirm &amp; create.
      </small>
      {drafting &&
        host &&
        createPortal(
          <HandoffDrafts
            drafts={drafting.drafts}
            linear={drafting.linear}
            reportOf={(key) => items.find((item) => item.key === key)?.reports[0]?.reference ?? null}
            onBack={() => {
              setDrafting(null);
              onDraftsOpen?.(false);
            }}
            onDone={() => {
              setDrafting(null);
              onDone?.();
            }}
          />,
          host,
        )}
    </div>
  );
}

/**
 * The handoff's dialogs, from the selection of issues to create onwards. It
 * is open while it is mounted and says when the owner has left it. It creates
 * nothing until "Confirm & create" in the drafts, and offers exactly the
 * `keys` it is given.
 *
 * Mount it somewhere that outlives the work items changing under it: a
 * linked item's card is drawn afresh, and the confirmation must not go with it.
 */
export function HandoffFlow({
  items,
  keys,
  back,
  note,
  onClosed,
}: {
  items: readonly WorkItem[];
  keys: readonly HandoffKey[];
  /** The words of the way back out of the selection, such as "Back to board". */
  back: string;
  /** Said above the list, when something needs saying about what is not on it. */
  note?: ReactNode;
  /** The owner left the handoff: closed the selection, or finished in the drafts. */
  onClosed: (finished: boolean) => void;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [stage, setStage] = useState<"selection" | "drafts">("selection");

  // Drawn under the board's own element, not inside a dialog it was opened from.
  useEffect(() => {
    setHost(anchor.current?.closest<HTMLElement>(".kb") ?? document.body);
  }, []);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (stage === "selection" && !element.open) element.showModal();
    if (stage !== "selection" && element.open) element.close();
  }, [stage, host]);

  return (
    <>
      <span ref={anchor} hidden />
      {host &&
        createPortal(
          <dialog
            ref={dialog}
            className="kb-dialog kb-handoff"
            aria-labelledby="kb-handoff-heading"
            data-testid="handoff-dialog"
            onClose={(event) => {
              // This dialog's own closing is not the closing of a dialog it was opened from.
              event.stopPropagation();
              if (stage === "selection") onClosed(false);
            }}
          >
            <div className="kb-modal">
              <div className="kb-line kb-top">
                <small>Step 1 of 2</small>
                <button type="button" className="kb-plain" onClick={() => onClosed(false)}>
                  Close
                </button>
              </div>
              <h2 id="kb-handoff-heading">Create Linear issues</h2>
              <p>
                Choose which issues to create. You’ll review the drafts next. Nothing is sent to Linear until you
                confirm.
              </p>
              {note}
              <HandoffSelection
                items={items}
                keys={keys}
                secondary={
                  <button type="button" className="kb-control" onClick={() => onClosed(false)}>
                    {back}
                  </button>
                }
                onDraftsOpen={(open) => setStage(open ? "drafts" : "selection")}
                onDone={() => onClosed(true)}
              />
            </div>
          </dialog>,
          host,
        )}
    </>
  );
}

/**
 * One way into the Linear handoff: a button, and the handoff it opens.
 * Pressing it creates nothing. The button goes when there is nothing to
 * offer; a handoff under way stays until the owner leaves it.
 */
export function HandoffStart({
  items,
  keys,
  label,
  testId,
  back,
  note,
  onDone,
}: {
  items: readonly WorkItem[];
  keys: readonly HandoffKey[];
  /** The button's words. They say that this goes on to Linear. */
  label: string;
  testId: string;
  back: string;
  note?: ReactNode;
  onDone?: () => void;
}) {
  // The keys offered are those on the button when it was pressed.
  const [offered, setOffered] = useState<readonly HandoffKey[] | null>(null);
  return (
    <>
      <button
        type="button"
        className="kb-control"
        data-testid={testId}
        hidden={keys.length === 0}
        disabled={keys.length === 0}
        onClick={() => setOffered(keys)}
      >
        {label}
      </button>
      {offered && (
        <HandoffFlow
          items={items}
          keys={offered}
          back={back}
          note={note}
          onClosed={(finished) => {
            setOffered(null);
            if (finished) onDone?.();
          }}
        />
      )}
    </>
  );
}

/**
 * The Linear handoff as Review changes' further step (its `handoff` slot):
 * one action in that dialog's bar. It acts on the changes listed there and
 * on no others.
 */
export function HandoffStep({ items, reviewed }: { items: readonly WorkItem[]; reviewed: ReviewedChanges }) {
  const keys = handoffKeys(items, reviewed.changes);
  const previewed = reviewed.changes.filter(
    (change) => change.by !== "hand" && (change.to === "backlog" || change.to === "to_do"),
  ).length;
  return (
    <HandoffStart
      items={items}
      keys={keys}
      label={`Create Linear issues (${keys.length}) →`}
      testId="handoff-start"
      back="Back to changes"
      note={
        previewed > 0 && (
          <p className="kb-dim" data-testid="handoff-previewed">
            {previewed} previewed by a profile {previewed === 1 ? "is" : "are"} not listed: a preview is not a
            placement until it is saved. Once saved, create its issue from its card.
          </p>
        )
      }
      onDone={reviewed.close}
    />
  );
}
