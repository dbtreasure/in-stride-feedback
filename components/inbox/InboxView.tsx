"use client";

import Link from "next/link";
import { createContext, useContext, useState, type ReactNode } from "react";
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
    <Link className="button" href={`/inbox/${next.reference}`} scroll={false}>
      Next report →
    </Link>
  );
}
