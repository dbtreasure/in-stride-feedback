"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LANE_LABEL } from "@/lib/kanban/view";
import { MAX_DRAFT_DESCRIPTION_CHARS, MAX_DRAFT_TITLE_CHARS } from "@/lib/linear/content";
import type { DraftView, PlannedLane } from "@/lib/linear/handoff";
import { LINEAR_PRIORITIES, PRIORITY_LABEL, isLinearPriority } from "@/lib/linear/port";
import { LinearDraftFields } from "./LinearDraftFields";
import styles from "./LinearDraftFields.module.css";
import { LinearMark } from "./LinearMark";

/** Whether issues can be created from this server, and where they would go. */
export interface HandoffLinear {
  availability: "available" | "not_configured" | "refused";
  teamName: string;
  projectName: string;
}

const issues = (count: number) => `${count} Linear issue${count === 1 ? "" : "s"}`;
const PLANNED: readonly PlannedLane[] = ["backlog", "to_do"];
const NOT_SENT = "Linear could not be asked right now, so nothing was created. Your drafts are unchanged.";

function tabLabel(draft: DraftView): string {
  // The whole title: a tab wraps rather than cutting it short.
  const title = draft.itemTitle;
  if (draft.status === "rejected") return `${title} · Not created`;
  if (draft.status === "unconfirmed") return `${title} · Unconfirmed`;
  return title;
}

const edits = (drafts: readonly DraftView[]) =>
  drafts.map((draft) => ({
    id: draft.id,
    title: draft.title,
    description: draft.description,
    priority: draft.priority,
    // Picking a relation type alone does not create a relationship.
    fields: { ...draft.fields, relation: draft.fields?.relatedId ? draft.fields.relation : undefined },
    ...(draft.plannedLane ? { plannedLane: draft.plannedLane } : {}),
  }));

/**
 * Step 2 of the Linear handoff, in a dialog of its own: one editable draft
 * per selected work item. Nothing reaches Linear until "Confirm & create".
 * A draft Linear refused says "Not created"; one whose outcome is unknown
 * says creation is unconfirmed. Either stays here, as worded, to edit and
 * retry; a retry asks Linear first and never makes a second issue. Linked
 * issues are then listed as Linear holds them, with their identifiers as
 * direct links, and any edits Linear does not hold are shown as not applied.
 */
export function HandoffDrafts({
  drafts: initial,
  linear,
  reportOf,
  onBack,
  onDone,
}: {
  drafts: DraftView[];
  linear: HandoffLinear;
  /** The reference of a work item's first report, to open its original feedback. */
  reportOf: (itemKey: string) => string | null;
  /** Only the explicit Back to selection button returns to the previous step. */
  onBack: () => void;
  /** Close the entire handoff, including on Escape. */
  onDone: () => void;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [drafts, setDrafts] = useState(initial);
  const [activeId, setActiveId] = useState(initial[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  /** How the dialog is being left, so closing it by Escape and by a button end the same way. */
  const leaving = useRef<"back" | "done" | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  const open = drafts.filter((draft) => draft.status !== "linked");
  const linked = drafts.filter((draft) => draft.status === "linked");
  const active = open.find((draft) => draft.id === activeId) ?? open[0];
  const position = active ? open.indexOf(active) : -1;
  const untitled = open.find((draft) => !draft.title.trim());
  const available = linear.availability === "available";
  const finished = open.length === 0;

  useEffect(() => {
    if (dialog.current) dialog.current.scrollTop = 0;
  }, [activeId, finished]);

  function change(patch: Partial<Pick<DraftView, "title" | "description" | "priority" | "plannedLane" | "fields">>) {
    if (!active) return;
    setDrafts((all) => all.map((draft) => (draft.id === active.id ? { ...draft, ...patch } : draft)));
  }

  async function post(method: "POST" | "PUT", path: string): Promise<DraftView[] | string> {
    try {
      const response = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ drafts: edits(open) }),
      });
      const answer = (await response.json().catch(() => null)) as {
        drafts?: DraftView[];
        error?: { message?: string };
      } | null;
      if (!response.ok || !answer?.drafts) return answer?.error?.message ?? NOT_SENT;
      return answer.drafts;
    } catch {
      return NOT_SENT;
    }
  }

  async function leave(how: "back" | "done") {
    leaving.current = how;
    if (!busy && !finished && !untitled) {
      setBusy(true);
      await post("PUT", "/api/kanban/handoff/drafts");
      router.refresh();
    }
    dialog.current?.close();
  }

  async function confirm() {
    if (untitled) {
      setActiveId(untitled.id);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await post("POST", "/api/kanban/handoff/confirm");
    setBusy(false);
    if (typeof result === "string") {
      setError(result);
      return;
    }
    setAttempted(true);
    const now = new Map(result.map((draft) => [draft.id, draft]));
    setDrafts((all) => all.map((draft) => now.get(draft.id) ?? draft));
    const firstUnlinked = result.find((draft) => draft.status !== "linked");
    if (firstUnlinked) setActiveId(firstUnlinked.id);
    // The board behind shows the new links, and only those Linear returned.
    if (result.some((draft) => draft.status === "linked")) router.refresh();
  }

  const destination = linked.some((draft) => draft.fields?.noProject)
    ? `team ${linear.teamName}`
    : `team ${linear.teamName}, project ${linear.projectName}`;

  return (
    <dialog
      ref={dialog}
      className={`kb-dialog kb-handoff ${styles.drafts}`}
      aria-labelledby="kb-handoff-drafts-heading"
      data-testid="handoff-drafts"
      onCancel={(event) => {
        event.preventDefault();
        void leave("done");
      }}
      onClose={(event) => {
        event.stopPropagation();
        if (leaving.current === "back") onBack();
        else onDone();
      }}
    >
      <div className="kb-modal">
        <div className="kb-line kb-top">
          <small>{finished ? `Linear · ${linear.teamName} team · Created` : `Step 2 of 2 · ${linear.teamName} team`}</small>
          <button type="button" className="kb-plain" disabled={busy} onClick={() => void leave("done")}>
            Close
          </button>
        </div>

        {finished ? (
          <>
            <h2 id="kb-handoff-drafts-heading" data-testid="handoff-confirmation">
              {issues(linked.length)} linked
            </h2>
            {linked.map((draft) => {
              const reference = reportOf(draft.itemKey);
              return (
                <div key={draft.id} className="kb-decision kb-sep" data-testid="handoff-linked" data-key={draft.itemKey}>
                  <b data-testid="handoff-linked-title">{draft.title}</b>
                  <div className="kb-line">
                    {draft.issue && <LinearMark link={draft.issue} />}
                    <small>
                      {draft.issue?.lane ? LANE_LABEL[draft.issue.lane] : (draft.issue?.stateName ?? "Created")} ·{" "}
                      {PRIORITY_LABEL[draft.priority]}
                    </small>
                  </div>
                  {draft.error && <p className="kb-notice" role="alert">{draft.error}</p>}
                  {draft.unapplied && (
                    <div className="kb-notice" role="status" data-testid="handoff-unapplied">
                      {draft.unapplied.notice}
                      <span className="kb-unapplied">
                        Your edits, kept here: “{draft.unapplied.title}” · {PRIORITY_LABEL[draft.unapplied.priority]}
                      </span>
                      {draft.unapplied.description !== draft.description && (
                        <details>
                          <summary>Your edited description</summary>
                          <p className="kb-pre">{draft.unapplied.description}</p>
                        </details>
                      )}
                    </div>
                  )}
                  {reference && (
                    <Link
                      className="kb-control kb-center"
                      href={`/kanban?report=${encodeURIComponent(reference)}`}
                      scroll={false}
                      onClick={() => void leave("done")}
                    >
                      View original feedback →
                    </Link>
                  )}
                </div>
              );
            })}
            <small>
              Created in Linear · {destination}. Linear now owns their status. No customer was notified.
            </small>
            <div className="kb-editbar">
              <button type="button" className="kb-control kb-primary kb-wide" onClick={() => void leave("done")}>
                Done
              </button>
            </div>
          </>
        ) : (
          active && (
            <>
              <h2 id="kb-handoff-drafts-heading">Review drafts before creating</h2>
              {linked.length > 0 && (
                <div className="kb-confirm" data-testid="handoff-partial">
                  {issues(linked.length)} created and linked:{" "}
                  {linked.map((draft) => draft.issue && <LinearMark key={draft.id} link={draft.issue} />)}
                </div>
              )}
              {linked.map((draft) => draft.error && (
                <p key={draft.id} className="kb-notice" role="alert">
                  {draft.issue?.identifier ?? draft.title} · {draft.error}
                </p>
              ))}
              {!available && (
                <p className="kb-notice" role="status" data-testid="handoff-unavailable">
                  Linear is not set up on this server, so issues cannot be created yet. Your drafts are saved in In
                  Stride only.
                </p>
              )}
              {(error || active.error) && (
                <p
                  id="kb-handoff-warning"
                  className="kb-notice"
                  role="alert"
                  data-testid="handoff-error"
                  data-status={error ? "error" : active.status}
                >
                  {error ?? active.error}
                  {/* Said here, above the fields and the Retry action, so it is read before either. */}
                  {!error && active.status === "unconfirmed" && (
                    <>
                      {" "}
                      <span data-testid="handoff-edits-warning">
                        If it was created, it keeps its original title and priority and your edits here will not be
                        applied.
                      </span>
                    </>
                  )}
                </p>
              )}
              <div className="kb-drafttabs">
                {open.map((draft, index) => (
                  <button
                    key={draft.id}
                    type="button"
                    className="kb-control"
                    aria-pressed={draft.id === active.id}
                    data-status={draft.status === "rejected" || draft.status === "unconfirmed" ? "unlinked" : draft.status}
                    data-testid="handoff-tab"
                    onClick={() => setActiveId(draft.id)}
                  >
                    {index + 1} · {tabLabel(draft)}
                  </button>
                ))}
              </div>
              <label className="kb-decision">
                <b>Issue title</b>
                <textarea
                  className="kb-editfield"
                  rows={2}
                  maxLength={MAX_DRAFT_TITLE_CHARS}
                  value={active.title}
                  onChange={(event) => change({ title: event.target.value })}
                />
              </label>
              <div className="kb-formrow">
                <label className="kb-decision">
                  Status
                  <select
                    className="kb-control"
                    value={active.plannedLane ?? ""}
                    onChange={(event) => {
                      const lane = PLANNED.find((option) => option === event.target.value);
                      if (lane) change({
                        plannedLane: lane,
                        ...(lane === "backlog" && active.fields?.cycleId
                          ? { fields: { ...active.fields, cycleId: undefined } }
                          : {}),
                      });
                    }}
                  >
                    {active.plannedLane === null && <option value="">Not staged</option>}
                    {PLANNED.map((lane) => (
                      <option key={lane} value={lane}>
                        {LANE_LABEL[lane]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="kb-decision">
                  Priority
                  <select
                    className="kb-control"
                    value={active.priority}
                    onChange={(event) => {
                      const priority = Number(event.target.value);
                      if (isLinearPriority(priority)) change({ priority });
                    }}
                  >
                    {LINEAR_PRIORITIES.map((priority) => (
                      <option key={priority} value={priority}>
                        {PRIORITY_LABEL[priority]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="kb-decision">
                <b>Description and acceptance check (optional)</b>
                <textarea
                  className="kb-editfield"
                  rows={4}
                  maxLength={MAX_DRAFT_DESCRIPTION_CHARS}
                  value={active.description}
                  onChange={(event) => change({ description: event.target.value })}
                />
              </label>
              <LinearDraftFields
                linear={linear}
                draftId={active.id}
                fields={active.fields ?? {}}
                onChange={(fields) => change(fields.cycleId ? { fields, plannedLane: "to_do" } : { fields })}
              />
              <small>
                Linked source · {active.itemTitle} ·{" "}
                {active.kind === "group"
                  ? `feedback group of ${active.reports} report${active.reports === 1 ? "" : "s"}`
                  : "single report"}
                <br />
                Internal comments, upvotes, escalation reasons and customer names stay in In Stride.
              </small>
              <div className="kb-foot kb-editbar">
                <button type="button" className="kb-control" disabled={busy} onClick={() => void leave("back")}>
                  Back to selection
                </button>
                {position < open.length - 1 && !attempted ? (
                  <button
                    type="button"
                    className="kb-control kb-primary"
                    disabled={!active.title.trim()}
                    onClick={() => setActiveId(open[position + 1]?.id ?? active.id)}
                  >
                    Review next draft →
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-describedby={error || active.error ? "kb-handoff-warning" : undefined}
                    className="kb-control kb-primary"
                    disabled={busy || !available || untitled !== undefined}
                    onClick={() => void confirm()}
                  >
                    {busy
                      ? leaving.current ? "Saving draft…" : "Creating in Linear…"
                      : attempted
                        ? `Retry ${issues(open.length)}`
                        : `Confirm & create ${issues(open.length)}`}
                  </button>
                )}
              </div>
              {attempted && <small>Retry checks Linear first, so a second issue is never created.</small>}
            </>
          )
        )}
      </div>
    </dialog>
  );
}
