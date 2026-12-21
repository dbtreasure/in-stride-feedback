// Pure: the one way a report is given a title from its own words: a short
// one wherever it is listed, and the unabridged one to hand on elsewhere.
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

const SENTENCE_END = /[.!?](?=\s+["“‘([]?\p{Lu}|$)/u;

/**
 * The first sentence of a comment, without its closing full stop. A sentence
 * ends at a mark followed by a capital letter or by nothing, so "No. 2" and
 * "v1.2" stay whole.
 */
function firstSentence(comment: string): string {
  const end = comment.search(SENTENCE_END);
  if (end === -1) return comment;
  const sentence = comment.slice(0, end + 1);
  return sentence.endsWith(".") ? sentence.slice(0, -1) : sentence;
}

/** The first sentence of a comment exactly as written, closing mark included. */
function wholeSentence(comment: string): string {
  const end = comment.search(SENTENCE_END);
  return end === -1 ? comment : comment.slice(0, end + 1);
}

/** The text cut at a word to fit the limit. Nothing is added to mark the cut. */
export function cutAtWord(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = text.slice(0, limit + 1);
  const lastSpace = room.lastIndexOf(" ");
  return (lastSpace > 0 ? room.slice(0, lastSpace) : text.slice(0, limit)).trimEnd();
}

/**
 * The report's own wording in full, or null when it has none: the same
 * source and order as `summaryTitle` (the first sentence of the comment, the
 * email subject, the task's title), with nothing shortened. This is the
 * wording to hand on outside In Stride; `summaryTitle` is only for display.
 */
export function sourceTitle(report: {
  comment: string | null;
  emailSubject?: string | null;
  taskTitle: string | null;
}): string | null {
  const comment = tidy(report.comment);
  if (comment) return wholeSentence(comment);
  return tidy(report.emailSubject) || tidy(report.taskTitle) || null;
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
