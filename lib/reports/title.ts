// Pure: the one way a report is given a short title, wherever it is listed.
import type { ReportRating, ReportSource } from "@/lib/db/schema";

/** About as long as a title gets before it is cut at a word. */
export const MAX_REPORT_TITLE_CHARS = 60;

const tidy = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** The text cut at a word boundary to fit, with an ellipsis when anything was left out. */
function fitted(text: string): string {
  if (text.length <= MAX_REPORT_TITLE_CHARS) return text;
  const room = text.slice(0, MAX_REPORT_TITLE_CHARS);
  const lastSpace = room.lastIndexOf(" ");
  const cut = lastSpace >= MAX_REPORT_TITLE_CHARS / 2 ? room.slice(0, lastSpace) : room.slice(0, -1);
  return `${cut.replace(/[\s,;:.–—-]+$/, "")}…`;
}

/**
 * The first sentence of a comment, without its closing full stop. A sentence
 * ends at a mark followed by a capital letter or by nothing, so "No. 2" and
 * "v1.2" stay whole.
 */
function firstSentence(comment: string): string {
  const end = comment.search(/[.!?](?=\s+["“‘([]?\p{Lu}|$)/u);
  if (end === -1) return comment;
  const sentence = comment.slice(0, end + 1);
  return sentence.endsWith(".") ? sentence.slice(0, -1) : sentence;
}

/**
 * A short title from the report's own words, or null when it has none to
 * offer. In order: the start of the sender's comment, the subject of an
 * emailed report, the title of the task it is about. Every word comes from
 * the report; nothing is summarised or inferred.
 */
export function summaryTitle(report: {
  comment: string | null;
  emailSubject?: string | null;
  taskTitle: string | null;
}): string | null {
  const comment = tidy(report.comment);
  if (comment) return fitted(firstSentence(comment));
  const subject = tidy(report.emailSubject);
  if (subject) return fitted(subject);
  const task = tidy(report.taskTitle);
  return task ? fitted(task) : null;
}

const SOURCE_NAMES: Record<ReportSource, string> = {
  form: "Feedback form report",
  email: "Email report",
  prompt: "Feedback prompt report",
};

const RATING_NAMES: Record<ReportRating, string> = {
  terrible: "Terrible",
  not_good: "Not good",
  fine: "Fine",
  great: "Great",
};

/**
 * The title a report is listed and opened under: `summaryTitle`, and for a
 * report with no words of its own, where it came from and its rating.
 */
export function reportTitle(report: {
  comment: string | null;
  emailSubject?: string | null;
  taskTitle: string | null;
  source: ReportSource;
  rating: ReportRating | null;
}): string {
  const summary = summaryTitle(report);
  if (summary) return summary;
  const name = SOURCE_NAMES[report.source];
  return report.rating === null ? name : `${name} · ${RATING_NAMES[report.rating]}`;
}
