import type { ReportRating, ReportSource } from "@/lib/db/schema";
import { ratingLabel } from "@/lib/triage/card-view";

/**
 * What the Inbox says about a report beyond the submission itself: its title,
 * whether it still needs triage, and the short context lines of its triage
 * card. Plain functions over data already loaded; nothing here is invented.
 */

const SOURCE_TITLES: Record<ReportSource, string> = {
  prompt: "Feedback prompt report",
  form: "Feedback form report",
  email: "Email report",
};

const SOURCE_LABELS: Record<ReportSource, string> = {
  prompt: "Feedback prompt",
  form: "Feedback form",
  email: "Email",
};

/** Where a report came from, as the card's top line names it. */
export function sourceLabel(source: ReportSource): string {
  return SOURCE_LABELS[source];
}

/**
 * A report has no title of its own. It is shown under the title of the task
 * it is about; a report about no task is named by where it came from.
 */
export function reportTitle(report: { taskTitle: string | null; source: ReportSource }): string {
  return report.taskTitle ?? SOURCE_TITLES[report.source];
}

/**
 * A report needs triage while it has no tag, or while an AI proposal still
 * waits for a staff member's decision.
 */
export function needsTriage(report: { tagCount: number; undecidedProposalCount: number }): boolean {
  return report.tagCount === 0 || report.undecidedProposalCount > 0;
}

export function triageStatusLabel(needs: boolean): string {
  return needs ? "Needs triage" : "Triaged";
}

export const INBOX_FILTERS = ["recent", "needs_triage"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

/** The rows one of the list's two views shows, in the order given. */
export function rowsFor<Row extends { needsTriage: boolean }>(
  rows: readonly Row[],
  filter: InboxFilter,
): Row[] {
  return filter === "recent" ? [...rows] : rows.filter((row) => row.needsTriage);
}

/**
 * The firm's account as staff read it: a trial or a paid customer. The
 * amount stays out of triage. Null when the report is attributed to no firm.
 */
export function accountLabel(monthlyRecurringRevenueCents: number | null): string | null {
  if (monthlyRecurringRevenueCents === null) return null;
  return monthlyRecurringRevenueCents === 0 ? "Trial, no paid revenue" : "Paid customer";
}

/** One sentence on how the report came about, from what was recorded. */
export function whatHappened(report: {
  source: ReportSource;
  taskTitle: string | null;
  customerName: string | null;
  rating: ReportRating | null;
}): string {
  const who = report.customerName;
  const rating = report.rating === null ? null : ratingLabel(report.rating);
  if (report.source === "email") {
    return `This report arrived by email, ${who ? `from ${who}` : "attributed to nobody"}, with ${rating ? `the rating ${rating}` : "no rating"}.`;
  }
  const subject = who ?? "Someone not attributed";
  if (report.source === "form") {
    return `${subject} opened the feedback form in Esquire and chose ${rating ?? "no rating"}.`;
  }
  const work = report.taskTitle ? `“${report.taskTitle}”` : "a task";
  return `${subject} rated ${work} ${rating ?? "without a rating"} when Esquire asked about it.`;
}
