"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  LANE_LABEL,
  OWNER_LANES,
  decisionLabel,
  isOwnerLane,
  type BoardLane,
} from "@/lib/kanban/view";
import { useBoardActions } from "./actions";

/**
 * A report opened over the board. Closing it, by the button or Escape,
 * returns to the board at `closeHref` without scrolling it.
 */
export function ReportDialog({
  closeHref,
  title,
  reference,
  children,
}: {
  closeHref: string;
  title: string;
  reference: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  // A different original report of the same group starts at its top.
  useEffect(() => {
    if (dialog.current) dialog.current.scrollTop = 0;
  }, [reference]);

  return (
    <dialog
      ref={dialog}
      className="kb-dialog"
      aria-labelledby="kb-dialog-heading"
      data-testid="report-dialog"
      onClose={() => router.replace(closeHref, { scroll: false })}
    >
      <div className="kb-modal">
        <div className="kb-line kb-top">
          <small>In Stride · Feedback detail</small>
          <button type="button" className="kb-plain" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
        <h2 id="kb-dialog-heading">{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

/** Where the open work item goes. Shown to the product owner only. */
export function Destination({
  itemKey,
  kind,
  lane,
}: {
  itemKey: string;
  /** Whether the work item is an approved group or a single report. */
  kind: "group" | "report";
  lane: BoardLane;
}) {
  const actions = useBoardActions();
  const [chosen, setChosen] = useState(lane);
  if (!actions) return null;
  return (
    <>
      <label className="kb-destination">
        Destination{" "}
        <select
          className="kb-control"
          value={chosen}
          onChange={(event) => {
            if (isOwnerLane(event.target.value)) setChosen(event.target.value);
          }}
        >
          {OWNER_LANES.map((option) => (
            <option key={option} value={option}>
              {LANE_LABEL[option]}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="kb-control kb-primary"
        disabled={actions.busy}
        onClick={() => {
          if (isOwnerLane(chosen)) void actions.move(itemKey, chosen);
        }}
      >
        {isOwnerLane(chosen) ? decisionLabel(kind, chosen) : "Apply decision"}
      </button>
    </>
  );
}

/** Switches between the original reports of a feedback group, inside the dialog. */
export function OriginalPicker({
  current,
  originals,
}: {
  current: string;
  originals: { reference: string; label: string; href: string }[];
}) {
  const router = useRouter();
  return (
    <label className="kb-decision">
      Original reports
      <select
        className="kb-control"
        value={current}
        onChange={(event) => {
          const next = originals.find((original) => original.reference === event.target.value);
          if (next) router.replace(next.href, { scroll: false });
        }}
      >
        {originals.map((original) => (
          <option key={original.reference} value={original.reference}>
            {original.label}
          </option>
        ))}
      </select>
    </label>
  );
}
