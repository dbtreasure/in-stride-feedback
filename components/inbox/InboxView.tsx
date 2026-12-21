"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { InboxRow } from "@/lib/inbox/rows";
import { rowsFor, type InboxFilter } from "@/lib/inbox/view";

type View = {
  rows: InboxRow[];
  filter: InboxFilter;
  setFilter: (filter: InboxFilter) => void;
};

const InboxViewContext = createContext<View | null>(null);

/**
 * What the Inbox is showing: every report and whether the list is on Recent
 * or Needs triage. The list and the open report share it, so "Next report"
 * follows the list the staff member is working through.
 */
export function InboxView({ rows, children }: { rows: InboxRow[] | null; children: ReactNode }) {
  const [filter, setFilter] = useState<InboxFilter>("recent");
  return (
    <InboxViewContext.Provider value={{ rows: rows ?? [], filter, setFilter }}>
      {children}
    </InboxViewContext.Provider>
  );
}

export function useInboxView(): View | null {
  return useContext(InboxViewContext);
}

/**
 * A link to the report after this one in the list as it is filtered now. When
 * this report has left the list (it was just triaged out of Needs triage),
 * that is the list's first report. Nothing when there is no other report.
 */
export function NextReportLink({ reference }: { reference: string }) {
  const view = useInboxView();
  if (!view) return null;
  const shown = rowsFor(view.rows, view.filter);
  const at = shown.findIndex((row) => row.reference === reference);
  const next = at === -1 ? shown[0] : shown[at + 1];
  if (!next) return null;
  return (
    <Link
      className="button"
      href={`/inbox/${next.reference}`}
      scroll={false}
      onClick={() => {
        arriving = next.reference;
      }}
    >
      Next report →
    </Link>
  );
}

/** The report "Next report" is on its way to, until it has arrived. */
let arriving: string | null = null;

/**
 * On a report reached with "Next report": brings its heading into view and
 * puts focus on it, so the new report starts at its title and is announced.
 * It does nothing for a report reached any other way, and nothing when a
 * report that is already open changes.
 */
export function ArrivalFocus({ reference, headingId }: { reference: string; headingId: string }) {
  useEffect(() => {
    if (arriving !== reference) return;
    arriving = null;
    const heading = document.getElementById(headingId);
    if (!heading) return;
    heading.scrollIntoView({ block: "start" });
    heading.focus({ preventScroll: true });
    // Beside the report, the list keeps its place: it moves only when the
    // report's own row is outside what shows. Stacked above the report, the
    // list does not scroll by itself and is left alone.
    const row = document.querySelector<HTMLElement>('aside[aria-label="Reports"] a[aria-current="page"]');
    const list = row?.closest("aside");
    if (row && list && list.scrollHeight > list.clientHeight) row.scrollIntoView({ block: "nearest" });
  }, [reference, headingId]);
  return null;
}

/** Where this tab keeps the report a staff role last had open. Each role has its own. */
const lastReportKey = (role: string) => `in-stride:last-report:${role}`;

/** A report's own address in the Inbox, as opposed to the Inbox itself or the group review. */
const REPORT_PATH = /^\/inbox\/(?!groups$)[^/]+$/;

/** The report this role last had open in the Inbox in this tab, or null. */
export function lastReport(role: string): string | null {
  try {
    return window.sessionStorage.getItem(lastReportKey(role));
  } catch {
    // Storage can be unavailable (private mode): the Inbox opens on the newest report.
    return null;
  }
}

/**
 * Remembers, for this tab and role, the report last open in the Inbox, and
 * returns to it when the Inbox is opened again without naming one: from the
 * board, the group review or Esquire. A report named in the address always
 * wins, and choosing "Inbox" while on a report is a request for the Inbox
 * itself, newest first, which is then what is remembered.
 */
export function useLastReport(pathname: string, rows: readonly InboxRow[], role: string): void {
  const router = useRouter();
  const known = rows.map((row) => row.reference).join(",");
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const from = previous.current;
    previous.current = pathname;
    const [, section, reference] = pathname.split("/");
    if (section !== "inbox" || reference === "groups") return;
    const references = known.split(",");
    try {
      if (reference) {
        if (references.includes(reference)) window.sessionStorage.setItem(lastReportKey(role), reference);
        return;
      }
      if (from !== null && REPORT_PATH.test(from)) {
        window.sessionStorage.removeItem(lastReportKey(role));
        return;
      }
      const last = window.sessionStorage.getItem(lastReportKey(role));
      if (last && last !== references[0] && references.includes(last)) {
        router.replace(`/inbox/${last}`, { scroll: false });
      }
    } catch {
      // Nothing is remembered; the Inbox opens on the newest report.
    }
  }, [pathname, known, router, role]);
}
