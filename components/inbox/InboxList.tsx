"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { InboxRow } from "@/lib/inbox/rows";
import { rowsFor, triageStatusLabel, type InboxFilter } from "@/lib/inbox/view";
import { firmLabel } from "@/lib/triage/card-view";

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
  footer,
}: {
  /** Every report, newest first. Null when the list could not be loaded. */
  rows: InboxRow[] | null;
  /** Below the rows: where group review is reached from once it exists. */
  footer?: ReactNode;
}) {
  const pathname = usePathname();
  const [filter, setFilter] = useState<InboxFilter>("recent");
  const [expanded, setExpanded] = useState(false);

  const all = rows ?? [];
  // The Inbox itself shows the newest report; a report's own address shows that one.
  const selected = pathname === "/inbox" ? all[0]?.reference : pathname.split("/")[2];
  const shown = rowsFor(all, filter);
  const waiting = rowsFor(all, "needs_triage").length;

  return (
    <aside className="stride-list" aria-label="Reports">
      <h1 className="cap">
        Inbox · {all.length} {all.length === 1 ? "report" : "reports"}
      </h1>
      <div className="stride-switch" role="group" aria-label="Show">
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

      {rows === null && (
        <p className="stride-list-note" role="alert">
          Reports could not be loaded right now. Reload to try again.
        </p>
      )}
      {rows !== null && shown.length === 0 && (
        <p className="stride-list-note">{all.length === 0 ? "No reports yet." : "All reports triaged"}</p>
      )}

      <ul className="stride-rows" data-expanded={expanded} data-testid="inbox-list">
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
                {firmLabel(row.firmName)} · {triageStatusLabel(row.needsTriage)}
                {row.escalated && (
                  <>
                    {" · "}
                    <span
                      className="stride-urgent"
                      role="note"
                      aria-label="Urgent review requested"
                      data-testid="inbox-urgent"
                    >
                      Urgent review
                    </span>
                  </>
                )}
              </small>
              {row.comment && <small className="stride-snippet">{row.comment}</small>}
            </Link>
          </li>
        ))}
      </ul>

      {shown.length > NARROW_LIMIT && (
        <button
          type="button"
          className="stride-all"
          data-many={shown.length > WIDE_LIMIT}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show fewer reports" : `Show all ${shown.length} in inbox`}
        </button>
      )}
      {footer}
    </aside>
  );
}
