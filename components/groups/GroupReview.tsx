"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useInboxView } from "@/components/inbox/InboxView";
import {
  ROW_STATE_LABEL,
  countsLabel,
  initiallyExcluded,
  previewCounts,
  type GroupReview as GroupReviewData,
  type ReviewGroup,
  type ReviewRow,
} from "@/lib/groups/view";
import { summaryTitle } from "@/lib/reports/title";

/** How often the review asks again while AI work is still waiting. */
const REFRESH_MS = 2000;
const REPORT_PARAM = "report";

type Answer = { review?: GroupReviewData; error?: { message?: string } } | null;

/** What the row says after the firm: the report's title from its own words, or their absence. */
function rowSummary(row: ReviewRow): string {
  return summaryTitle({ comment: row.comment, taskTitle: null }) ?? "No comment";
}

/**
 * The group review. Every original report is a row under its group: the link
 * opens the report over the review, and the checkbox beside it, a separate
 * control, decides whether approving the group takes the report in or holds
 * it back. Nothing is in a group until its Approve button is used.
 *
 * The open report follows the address (`?report=`), and the page renders it:
 * the same complete, working report as in the Inbox. Unsaved checkboxes,
 * scroll position and focus survive opening and closing it, because the
 * review itself stays mounted throughout.
 */
export function GroupReview({
  initial,
  opened: openedByAddress,
  children,
}: {
  initial: GroupReviewData;
  /** The reference in the address, whose report the page rendered as `children`. */
  opened: string | null;
  /** The open report, rendered by the page. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const inbox = useInboxView();
  const [review, setReview] = useState(initial);
  // Checkboxes a triager has changed, by group. An untouched group starts
  // with only its held reports unticked.
  const [overrides, setOverrides] = useState<Record<string, string[]>>({});
  // Approved groups whose checkboxes a staff member has asked to see again.
  const [revisiting, setRevisiting] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The report showing: the address's, or one just asked for or just closed,
  // so the window opens and closes at once while the address catches up.
  const [opened, setOpened] = useState<string | null>(openedByAddress);
  const [seenAddress, setSeenAddress] = useState(openedByAddress);
  if (openedByAddress !== seenAddress) {
    setSeenAddress(openedByAddress);
    setOpened(openedByAddress);
  }
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  // Whether this page pushed the history entry the open report lives in.
  const pushed = useRef(false);
  // A refresh that began before a change must not overwrite that change.
  const version = useRef(0);

  const excludedIn = (group: ReviewGroup): string[] =>
    overrides[group.id] ?? initiallyExcluded(group.rows);

  const send = useCallback(async (path: string, body: unknown): Promise<boolean> => {
    setBusy(true);
    setError(null);
    version.current += 1;
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = (await response.json().catch(() => null)) as Answer;
      if (!response.ok) {
        setError(answer?.error?.message ?? "That did not work. Please try again.");
        return false;
      }
      // Placing one report answers with that report only: read the review again.
      const next =
        answer?.review ??
        ((await (await fetch("/api/inbox/groups", { cache: "no-store" })).json()) as Answer)?.review;
      if (next) {
        version.current += 1;
        setReview(next);
      }
      // The Inbox list beside the review counts the groups still waiting.
      router.refresh();
      return true;
    } catch {
      setError("The server could not be reached. Please try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }, [router]);

  // While AI work is waiting, look again now and then. Each look is also a
  // use of the Inbox, which is what starts a job that has become due.
  const waiting = review.waitingJobs > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(async () => {
      const asked = version.current;
      try {
        const response = await fetch("/api/inbox/groups", { cache: "no-store" });
        if (!response.ok) return;
        const answer = (await response.json()) as { review: GroupReviewData };
        if (version.current === asked) setReview(answer.review);
      } catch {
        // A missed refresh is not worth a message; the next one follows.
      }
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  const isOpen = opened !== null;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (isOpen && !element.open) element.showModal();
    if (!isOpen && element.open) element.close();
    if (!isOpen && opener.current) {
      // Back to the row the report was opened from, without moving the page.
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [isOpen]);

  function openReport(reference: string, from: HTMLElement) {
    opener.current = from;
    pushed.current = true;
    setOpened(reference);
    router.push(`/inbox/groups?${REPORT_PARAM}=${reference}`, { scroll: false });
  }

  function closeReport() {
    setOpened(null);
    if (pushed.current) {
      // Leaves through the entry this page made.
      pushed.current = false;
      router.back();
      return;
    }
    router.replace("/inbox/groups", { scroll: false });
  }

  function toggle(group: ReviewGroup, reference: string, include: boolean) {
    const excluded = new Set(excludedIn(group));
    if (include) excluded.delete(reference);
    else excluded.add(reference);
    setOverrides((current) => ({ ...current, [group.id]: [...excluded] }));
  }

  async function approve(group: ReviewGroup) {
    const done = await send(`/api/inbox/groups/${group.id}/approval`, {
      excluded: excludedIn(group),
    });
    if (done) {
      setOverrides((current) => {
        const { [group.id]: _settled, ...rest } = current;
        return rest;
      });
      setRevisiting((current) => current.filter((id) => id !== group.id));
    }
  }

  const allRows = [...review.groups.flatMap((group) => group.rows), ...review.standAlone];
  // A held report is a decision already made; only AI's untouched proposals wait.
  const awaiting = allRows.some((row) => row.state === "proposed");
  const openedRow = opened ? allRows.find((row) => row.reference === opened) : undefined;
  // Reports a triager has asked urgent review for, as the Inbox list marks them.
  const urgent = new Set(
    (inbox?.rows ?? []).filter((row) => row.escalated).map((row) => row.reference),
  );
  const nothing = review.groups.length === 0 && review.standAlone.length === 0;
  const approvedGroups = review.groups.filter((group) => group.status === "approved").length;
  const originals = review.groups.reduce((sum, group) => sum + group.rows.length, 0);
  // Held is a saved decision. A row unticked on this screen is only held once
  // its group is approved: until then it is counted apart and says so, because
  // a reload would tick it again.
  const heldBack = review.groups.flatMap((group) => group.rows).filter((row) => row.state === "held").length;
  const toBeHeld = review.groups.reduce((sum, group) => {
    const excluded = new Set(excludedIn(group));
    return sum + group.rows.filter((row) => row.state === "proposed" && excluded.has(row.reference)).length;
  }, 0);

  return (
    <div className="group-review" data-testid="group-review">
      <div className="gr-main">
        <div>
          <p className="gr-cap" data-testid="group-review-state">
            {awaiting
              ? `Suggested grouping · Awaiting approval${
                  approvedGroups > 0
                    ? ` · ${approvedGroups} ${approvedGroups === 1 ? "group" : "groups"} approved`
                    : ""
                }`
              : nothing
                ? "Nothing to review yet"
                : "Approved grouping"}
          </p>
          <h1>Feedback groups</h1>
          <p>
            {awaiting || nothing
              ? "Open a report to check the details. Uncheck it to review it separately."
              : "Open any report to review the original feedback."}
          </p>
        </div>

        {waiting && (
          <p className="gr-dim" role="status" data-testid="group-review-waiting">
            AI is still working on {review.waitingJobs}{" "}
            {review.waitingJobs === 1 ? "report" : "reports"}. Proposals appear here as they arrive.
          </p>
        )}
        {nothing && !waiting && (
          <p className="gr-dim" data-testid="group-review-empty">
            No feedback groups yet. Groups appear here when AI proposes them or a staff member makes
            one.
          </p>
        )}
        {error && (
          <p className="gr-error" role="alert">
            {error}
          </p>
        )}

        {review.groups.map((group) => {
          const excluded = new Set(excludedIn(group));
          const open = group.rows.filter((row) => row.state !== "member");
          const held = open.filter((row) => excluded.has(row.reference)).length;
          const approved = group.status === "approved";
          // An approved group shows its decisions; its checkboxes come back
          // when a staff member revisits it or AI proposes another report.
          const editing =
            !approved || revisiting.includes(group.id) || open.some((row) => row.state === "proposed");
          const headingId = `group-${group.id}`;
          return (
            <section
              key={group.id}
              className="gr-group"
              aria-labelledby={headingId}
              data-testid="review-group"
              data-status={group.status}
            >
              <div className="gr-group-head">
                <h2 id={headingId}>
                  {approved ? (
                    // An approved group is a work item: its title opens it on the board.
                    <Link className="gr-area-link" href={`/kanban?group=${group.id}`}>
                      {group.title}
                    </Link>
                  ) : (
                    group.title
                  )}
                  <span className="visually-hidden">
                    {" "}
                    (
                    <span data-testid="group-status">
                      {approved ? "Approved group" : "Suggested by AI · Not approved"}
                    </span>
                    )
                  </span>
                </h2>
                {approved && (
                  <span className="gr-label gr-approved" aria-hidden="true" data-testid="group-approved">
                    ✓ Approved
                  </span>
                )}
                <span className="gr-label" data-testid="group-counts">
                  {countsLabel(editing && open.length > 0 ? previewCounts(group.rows, excluded) : group.counts)}
                </span>
              </div>
              {group.rehearsal && (
                <p className="gr-dim gr-rehearsal" data-testid="group-rehearsal">
                  Rehearsal data: preapproved by a seed script, not by AI or staff
                </p>
              )}
              <ul className="gr-rows">
                {group.rows.map((row) => {
                  const out = row.state !== "member" && excluded.has(row.reference);
                  return (
                    <li
                      key={row.reference}
                      className={out ? "gr-membership gr-held" : "gr-membership"}
                      data-pending-hold={out && row.state !== "held" ? "" : undefined}
                      data-testid="group-row"
                      data-reference={row.reference}
                      data-state={row.state}
                    >
                      {row.state === "member" || !editing ? (
                        <span className="gr-included">
                          <span aria-hidden="true">{out ? "–" : "✓"}</span>
                          <span className="visually-hidden">
                            {out ? ROW_STATE_LABEL.held : ROW_STATE_LABEL.member}
                          </span>
                        </span>
                      ) : (
                        <label>
                          <input
                            type="checkbox"
                            checked={!out}
                            disabled={busy}
                            aria-label={`Include report ${row.reference} from ${row.firmName ?? "an unknown sender"}`}
                            onChange={(event) => toggle(group, row.reference, event.target.checked)}
                          />
                        </label>
                      )}
                      <RowLink row={row} urgent={urgent.has(row.reference)} onOpen={openReport}>
                        {!out
                          ? ""
                          : row.state === "held"
                            ? " · Held for review"
                            : " · Will be held when you approve · Not saved yet"}
                      </RowLink>
                    </li>
                  );
                })}
              </ul>
              {open.length > 0 && (
                <div className="gr-bar gr-group-bar">
                  {editing ? (
                    <button
                      type="button"
                      className="gr-primary"
                      disabled={busy || (approved && held === open.length)}
                      aria-label={`${approved ? "Approve changes" : "Approve group"}: ${group.title}`}
                      onClick={() => void approve(group)}
                    >
                      {approved ? "Approve changes" : "Approve group"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={`Revisit grouping: ${group.title}`}
                      onClick={() => setRevisiting((current) => [...current, group.id])}
                    >
                      Revisit grouping
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {review.standAlone.length > 0 && (
          <section className="gr-group" aria-labelledby="group-stand-alone" data-testid="stand-alone">
            <div className="gr-group-head">
              <h2 id="group-stand-alone">Standing alone</h2>
              <span className="gr-label">
                {review.standAlone.length} {review.standAlone.length === 1 ? "report" : "reports"}
              </span>
            </div>
            <ul className="gr-rows">
              {review.standAlone.map((row) => (
                <li
                  key={row.reference}
                  className="gr-membership gr-alone"
                  data-testid="stand-alone-row"
                  data-reference={row.reference}
                  data-state={row.state}
                >
                  <span className="gr-included">
                    <span aria-hidden="true">{row.state === "member" ? "✓" : "·"}</span>
                    <span className="visually-hidden">
                      {row.state === "member" ? "Stands alone" : "Suggested by AI, not confirmed"}
                    </span>
                  </span>
                  <RowLink row={row} urgent={urgent.has(row.reference)} onOpen={openReport} />
                  {row.state !== "member" && (
                    <button
                      type="button"
                      className="gr-small"
                      disabled={busy}
                      aria-label={`Confirm ${row.reference} stands alone`}
                      onClick={() =>
                        void send(`/api/inbox/reports/${row.reference}/grouping`, { standAlone: true })
                      }
                    >
                      Confirm
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {review.groups.length > 0 && (
          <div className="gr-rule">
            <p data-testid="review-held">
              {heldBack} held for individual review
              {toBeHeld > 0 && ` · ${toBeHeld} more will be held when you approve, not saved yet`} · All{" "}
              {originals} originals preserved
            </p>
          </div>
        )}
      </div>

      <dialog
        ref={dialog}
        className="gr-report-window"
        aria-label={opened ? `Report ${opened}` : "Report"}
        data-testid="report-overlay"
        onCancel={(event) => {
          // Escape closes through the address, like the buttons do.
          event.preventDefault();
          closeReport();
        }}
        onClick={(event) => {
          if (event.target === dialog.current) closeReport();
        }}
      >
        {opened && (
          <div className="gr-report">
            <div className="gr-report-top">
              <button type="button" onClick={closeReport}>
                ← Feedback groups
              </button>
              <button type="button" className="gr-exit" aria-label="Close report" onClick={closeReport}>
                ×
              </button>
            </div>
            {openedRow && (
              <section className="gr-report-group" aria-label="Feedback group" data-testid="overlay-grouping">
                <b>{ROW_STATE_LABEL[openedRow.state]}</b>
                {openedRow.reason ? `: ${openedRow.reason}` : ""}
                {openedRow.duplicateOf && (
                  <div>
                    Likely duplicate of {openedRow.duplicateOf.reference}
                    {openedRow.duplicateOf.reason ? `: ${openedRow.duplicateOf.reason}` : ""}
                  </div>
                )}
              </section>
            )}
            {opened === openedByAddress ? (
              children
            ) : (
              <p className="gr-dim gr-report-note">Loading the report…</p>
            )}
          </div>
        )}
      </dialog>
    </div>
  );
}

/** One original report as a link: reference, firm and the attorney's words. */
function RowLink({
  row,
  urgent,
  onOpen,
  children,
}: {
  row: ReviewRow;
  /** Whether a triager has asked for urgent review of the report. */
  urgent: boolean;
  onOpen: (reference: string, from: HTMLElement) => void;
  children?: React.ReactNode;
}) {
  return (
    <a
      className="gr-open"
      href={`?${REPORT_PARAM}=${row.reference}`}
      aria-haspopup="dialog"
      data-testid="group-row-link"
      onClick={(event) => {
        // A modified click still opens the report's own address in a new tab.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        onOpen(row.reference, event.currentTarget);
      }}
    >
      <span className="gr-ref">{row.reference}</span>
      <span className="gr-firm">{row.firmName ?? "Unknown sender"}</span>
      <span className="gr-issue-name">
        {rowSummary(row)}
        {row.duplicateOf ? ` · Likely duplicate of ${row.duplicateOf.reference}` : ""}
        {children}
        {urgent && (
          <>
            {" "}
            <span
              className="urgent-flag"
              role="note"
              aria-label="Urgent review requested"
              data-testid="inbox-urgent"
            >
              Urgent review
            </span>
          </>
        )}
      </span>
      <span className="gr-arrow" aria-hidden="true">
        ›
      </span>
    </a>
  );
}
