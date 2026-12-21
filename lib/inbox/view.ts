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

/** The longest stretch of the attorney's own request quoted in "What happened". */
const MAX_REQUEST_CHARS = 180;

function shortened(text: string): string {
  const tidy = text.trim().replace(/\s+/g, " ");
  return tidy.length <= MAX_REQUEST_CHARS ? tidy : `${tidy.slice(0, MAX_REQUEST_CHARS - 1).trimEnd()}…`;
}

/**
 * What the attorney had asked for when Esquire asked for feedback: their last
 * message before the reply that earned the feedback prompt. Null when the
 * conversation marks no such reply, or nothing of theirs precedes it.
 */
export function requestBehindPrompt(
  excerpt: readonly { role: string; content: string; earnedPrompt: boolean }[],
): string | null {
  const earned = excerpt.findIndex((message) => message.earnedPrompt);
  if (earned === -1) return null;
  const request = excerpt.slice(0, earned).findLast((message) => message.role === "user");
  return request ? shortened(request.content) : null;
}

/**
 * A sentence or two on the work the report is about, from what was recorded:
 * the task, what the attorney asked for, and where the report came from. The
 * rating leads the card and is not repeated here. Nothing is inferred: a
 * report with no task says only how it arrived.
 */
export function whatHappened(report: {
  source: ReportSource;
  taskTitle: string | null;
  customerName: string | null;
  /** The attorney's request, from `requestBehindPrompt`. */
  request: string | null;
}): string {
  const who = report.customerName;
  if (report.source === "email") {
    return `This report arrived by email, ${who ? `from ${who}` : "attributed to nobody"}. It is not tied to a task in Esquire.`;
  }
  const subject = who ?? "Someone not attributed";
  if (report.source === "form") {
    return `${subject} sent this from the feedback form in Esquire, not in answer to a feedback prompt. It is not tied to a task.`;
  }
  const work = report.taskTitle ? `“${report.taskTitle}”` : "a task";
  if (report.request === null) {
    return `${subject} was working with Esquire on ${work} when Esquire asked for feedback.`;
  }
  return `${subject} asked Esquire: “${report.request}” Esquire answered with ${work} and then asked for feedback.`;
}
