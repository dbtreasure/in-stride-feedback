"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { TriageCard } from "@/components/triage/TriageCard";
import {
  ROW_STATE_LABEL,
  countsLabel,
  initiallyExcluded,
  previewCounts,
  type GroupReview as GroupReviewData,
  type ReviewGroup,
  type ReviewRow,
} from "@/lib/groups/view";
import type { TriageCardView } from "@/lib/triage/card-view";

/** How often the review asks again while AI work is still waiting. */
const REFRESH_MS = 2000;
const REPORT_PARAM = "report";

type Answer = { review?: GroupReviewData; error?: { message?: string } } | null;

type Opened =
  | { reference: string; status: "loading" }
  | { reference: string; status: "failed" }
  | { reference: string; status: "found"; card: TriageCardView };

function openReference(): string | null {
  return new URLSearchParams(window.location.search).get(REPORT_PARAM);
}

/** What the row says after the firm: the attorney's own words, or their absence. */
function rowSummary(row: ReviewRow): string {
  return row.comment ?? "No comment";
}

/**
 * The group review. Every original report is a row under its group: the link
 * opens the report over the review, and the checkbox beside it, a separate
 * control, decides whether approving the group takes the report in or holds
 * it back. Nothing is in a group until its Approve button is used.
 *
 * Unsaved checkboxes, scroll position and focus survive opening and closing a
 * report, because the review never leaves the page.
 */
export function GroupReview({ initial }: { initial: GroupReviewData }) {
  const [review, setReview] = useState(initial);
  // Checkboxes a triager has changed, by group. An untouched group starts
  // with only its held reports unticked.
  const [overrides, setOverrides] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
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
      return true;
    } catch {
      setError("The server could not be reached. Please try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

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

  // The open report follows the address, so Back closes it and a reload or a
  // shared link opens it again.
  const show = useCallback(async (reference: string | null) => {
    if (reference === null) {
      setOpened(null);
      return;
    }
    setOpened({ reference, status: "loading" });
    try {
      const response = await fetch(`/api/inbox/reports/${encodeURIComponent(reference)}`, {
        cache: "no-store",
      });
      const answer = (await response.json().catch(() => null)) as { card?: TriageCardView } | null;
      setOpened((current) =>
        current?.reference !== reference
          ? current
          : response.ok && answer?.card
            ? { reference, status: "found", card: answer.card }
            : { reference, status: "failed" },
      );
    } catch {
      setOpened((current) =>
        current?.reference === reference ? { reference, status: "failed" } : current,
      );
    }
  }, []);

  useEffect(() => {
    const sync = () => {
      pushed.current = false;
      void show(openReference());
    };
    const first = openReference();
    if (first) void show(first);
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [show]);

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
    const url = new URL(window.location.href);
    url.searchParams.set(REPORT_PARAM, reference);
    window.history.pushState(null, "", url);
    pushed.current = true;
    void show(reference);
  }

  function closeReport() {
    if (pushed.current) {
      // Leaves through the entry this page made; popstate does the rest.
      window.history.back();
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete(REPORT_PARAM);
    window.history.replaceState(null, "", url);
    void show(null);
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
    }
  }

  const allRows = [...review.groups.flatMap((group) => group.rows), ...review.standAlone];
  // A held report is a decision already made; only AI's untouched proposals wait.
  const awaiting = allRows.some((row) => row.state === "proposed");
  const openedRow = opened ? allRows.find((row) => row.reference === opened.reference) : undefined;
  const nothing = review.groups.length === 0 && review.standAlone.length === 0;

  return (
    <div className="group-review" data-testid="group-review">
      <header>
        <p className="gr-cap" data-testid="group-review-state">
          {awaiting
            ? "Suggested grouping · Awaiting approval"
            : nothing
              ? "Nothing to review yet"
              : "Grouping reviewed"}
        </p>
        <h1>Feedback groups</h1>
        <p>Open a report to check the details. Uncheck it to review it separately.</p>
      </header>

      {waiting && (
        <p className="gr-waiting" role="status" data-testid="group-review-waiting">
          AI is still working on {review.waitingJobs}{" "}
          {review.waitingJobs === 1 ? "report" : "reports"}. Proposals appear here as they arrive.
        </p>
      )}
      {nothing && !waiting && (
        <p className="gr-empty" data-testid="group-review-empty">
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
              <h2 id={headingId}>{group.title}</h2>
              <span className="gr-label" data-testid="group-counts">
                {countsLabel(open.length > 0 ? previewCounts(group.rows, excluded) : group.counts)}
              </span>
            </div>
            <p className="gr-status">
              <span data-testid="group-status">
                {group.status === "approved" ? "Approved group" : "Suggested by AI · Not approved"}
              </span>
              {open.length > 0 && group.status === "approved" && (
                <> · {countsLabel(group.counts)} in the group now</>
              )}
              {group.rehearsal && (
                <strong className="gr-rehearsal" data-testid="group-rehearsal">
                  {" "}
                  · Rehearsal data: preapproved by a seed script, not by AI or staff
                </strong>
              )}
            </p>
            <ul className="gr-rows">
              {group.rows.map((row) => {
                const out = row.state !== "member" && excluded.has(row.reference);
                return (
                  <li
                    key={row.reference}
                    className={out ? "gr-row gr-row-held" : "gr-row"}
                    data-testid="group-row"
                    data-reference={row.reference}
                    data-state={row.state}
                  >
                    {row.state === "member" ? (
                      <span className="gr-check" title={ROW_STATE_LABEL.member}>
                        <span aria-hidden="true">✓</span>
                        <span className="visually-hidden">{ROW_STATE_LABEL.member}</span>
                      </span>
                    ) : (
                      <label className="gr-check">
                        <input
                          type="checkbox"
                          checked={!out}
                          disabled={busy}
                          aria-label={`Include report ${row.reference} from ${row.firmName ?? "an unknown sender"}`}
                          onChange={(event) => toggle(group, row.reference, event.target.checked)}
                        />
                      </label>
                    )}
                    <RowLink row={row} onOpen={openReport}>
                      {out ? " · Held for review" : ""}
                    </RowLink>
                  </li>
                );
              })}
            </ul>
            {open.length > 0 && (
              <div className="gr-actions">
                <p data-testid="group-held">
                  {held} held for individual review · All {group.rows.length} originals preserved
                </p>
                <button
                  type="button"
                  className="gr-button gr-button-primary"
                  disabled={busy || (group.status === "approved" && held === open.length)}
                  aria-label={`${group.status === "approved" ? "Approve changes" : "Approve group"}: ${group.title}`}
                  onClick={() => void approve(group)}
                >
                  {group.status === "approved" ? "Approve changes" : "Approve group"}
                </button>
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
          <p className="gr-status">In no group. AI&apos;s suggestion counts once you confirm it.</p>
          <ul className="gr-rows">
            {review.standAlone.map((row) => (
              <li
                key={row.reference}
                className="gr-row gr-row-alone"
                data-testid="stand-alone-row"
                data-reference={row.reference}
                data-state={row.state}
              >
                <span className="gr-check" title={row.state === "member" ? "Stands alone" : "Suggested by AI"}>
                  <span aria-hidden="true">{row.state === "member" ? "✓" : "·"}</span>
                  <span className="visually-hidden">
                    {row.state === "member" ? "Stands alone" : "Suggested by AI, not confirmed"}
                  </span>
                </span>
                <RowLink row={row} onOpen={openReport} />
                {row.state !== "member" && (
                  <button
                    type="button"
                    className="gr-button gr-button-small"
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

      <dialog
        ref={dialog}
        className="gr-dialog"
        aria-label={opened ? `Report ${opened.reference}` : "Report"}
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
          <div className="gr-dialog-body">
            <div className="gr-dialog-bar">
              <button type="button" className="gr-back" onClick={closeReport}>
                ← Feedback groups
              </button>
              <button type="button" className="gr-close" aria-label="Close report" onClick={closeReport}>
                ×
              </button>
            </div>
            {opened.status === "loading" && <p className="gr-status">Loading the report…</p>}
            {opened.status === "failed" && (
              <p className="gr-error" role="alert">
                The report {opened.reference} could not be loaded. Close and try again.
              </p>
            )}
            {opened.status === "found" && (
              <TriageCard card={opened.card}>
                {openedRow && (
                  <section className="triage-card-section" aria-label="Feedback group" data-testid="overlay-grouping">
                    <h3>Feedback group</h3>
                    <p>
                      <strong>{ROW_STATE_LABEL[openedRow.state]}</strong>
                      {openedRow.reason ? `: ${openedRow.reason}` : ""}
                    </p>
                    {openedRow.duplicateOf && (
                      <p>
                        Likely duplicate of {openedRow.duplicateOf.reference}
                        {openedRow.duplicateOf.reason ? `: ${openedRow.duplicateOf.reason}` : ""}
                      </p>
                    )}
                  </section>
                )}
                <p>
                  <a className="gr-link" href={`/inbox/${opened.card.reference}`}>
                    Open the full triage card
                  </a>{" "}
                  <span className="hint">to tag, comment, upvote or escalate.</span>
                </p>
              </TriageCard>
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
  onOpen,
  children,
}: {
  row: ReviewRow;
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
      <span className="gr-summary">
        {rowSummary(row)}
        {row.duplicateOf ? ` · Likely duplicate of ${row.duplicateOf.reference}` : ""}
        {children}
      </span>
      <span className="gr-arrow" aria-hidden="true">
        ›
      </span>
    </a>
  );
}
