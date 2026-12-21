"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useState, type ReactNode } from "react";
import type { PersonaRole } from "@/lib/db/schema";
import type { InboxRow } from "@/lib/inbox/rows";
import { rowsFor, triageStatusLabel } from "@/lib/inbox/view";
import { useInboxView, useRememberReport } from "./InboxView";
import { UNKNOWN_SENDER_LABEL, firmLabel } from "@/lib/triage/card-view";

/** How many rows show before "Show all": ten beside the report, two stacked above it. */
const WIDE_LIMIT = 10;
const NARROW_LIMIT = 2;

/**
 * The Inbox list that stays beside the selected report: Recent or Needs
 * triage, one row per report. The selected row is marked with aria-current
 * and a neutral style of its own, apart from the triage status and the urgent
 * review cue. Which view is showing survives moving between reports.
 */
export function InboxList({
  rows,
  proposedGroups,
  role,
  footer,
}: {
  /** The staff role looking at the list: each remembers its own last report. */
  role: PersonaRole;
  /** Feedback groups AI has proposed that no staff member has approved yet. */
  proposedGroups: number;
  /** Every report, newest first. Null when the list could not be loaded. */
  rows: InboxRow[] | null;
  /** Below the rows: where group review is reached from once it exists. */
  footer?: ReactNode;
}) {
  const pathname = usePathname();
  const view = useInboxView();
  const filter = view?.filter ?? "recent";
  const setFilter = view?.setFilter ?? (() => {});
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  const all = rows ?? [];
  useRememberReport(pathname, all, role);
  // The Inbox itself shows the newest report; a report's own address shows that one.
  const selected = pathname === "/inbox" ? all[0]?.reference : pathname.split("/")[2];
  const shown = rowsFor(all, filter);
  const waiting = rowsFor(all, "needs_triage").length;

  return (
    <aside aria-label="Reports">
      <h1 className="cap">
        Inbox · {all.length} {all.length === 1 ? "report" : "reports"}
      </h1>
      <div className="switch" role="group" aria-label="Show">
        <button type="button" aria-pressed={filter === "recent"} onClick={() => setFilter("recent")}>
          Recent
        </button>
        <button
          type="button"
          aria-pressed={filter === "needs_triage"}
          onClick={() => setFilter("needs_triage")}
        >
          Needs triage · <span data-testid="inbox-needs-triage-count">{waiting}</span>
        </button>
      </div>

      <ul id={listId} className={expanded ? "expanded" : undefined} data-testid="inbox-list">
        {shown.map((row) => (
          <li key={row.reference} data-testid="inbox-report" data-needs-triage={row.needsTriage}>
            <Link
              href={`/inbox/${row.reference}`}
              aria-current={row.reference === selected ? "page" : undefined}
              scroll={false}
            >
              <span className="rtitle">{row.title}</span>
              <small>
                <span data-testid="inbox-report-reference">{row.reference}</span> ·{" "}
                {row.source === "email" && (
                  <>
                    <span data-testid="report-source">Email</span> ·{" "}
                  </>
                )}
                {firmLabel(row.firmName)} · {triageStatusLabel(row.needsTriage)}
                {row.rating === null && (
                  <>
                    <span className="visually-hidden"> · </span>
                    <span className="visually-hidden" data-testid="report-rating">
                      No rating
                    </span>
                  </>
                )}
              </small>
              {row.unknownSender && (
                <small className="row-flag" data-testid="unknown-sender">
                  {UNKNOWN_SENDER_LABEL}
                </small>
              )}
              {row.followUpOf && (
                <small className="row-flag" data-testid="follow-up-of">
                  Follow-up of {row.followUpOf}
                </small>
              )}
              {row.escalated && (
                <span
                  className="urgent-flag"
                  role="note"
                  aria-label="Urgent review requested"
                  data-testid="inbox-urgent"
                >
                  Urgent review
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>

      {rows === null && (
        <div className="reel" role="alert">
          Reports could not be loaded right now. Reload to try again.
        </div>
      )}
      {rows !== null && shown.length === 0 && (
        <div className="reel">{all.length === 0 ? "No reports yet." : "All reports triaged"}</div>
      )}
      {shown.length > NARROW_LIMIT && (
        <button
          type="button"
          className="all"
          data-many={shown.length > WIDE_LIMIT}
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show recent reports" : `Show all ${shown.length} in inbox`}
        </button>
      )}
      <div className="rule groups">
        <Link className="groups-link" href="/inbox/groups" data-testid="inbox-groups-link">
          {proposedGroups > 0
            ? `Review ${proposedGroups} suggested ${proposedGroups === 1 ? "group" : "groups"} →`
            : "Feedback groups →"}
        </Link>
        {footer}
      </div>
    </aside>
  );
}
