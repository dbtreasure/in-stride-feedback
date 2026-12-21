// What the app takes from a received email. Everything in an email is
// untrusted text written by its sender: it is cut to size, kept as plain text
// and never interpreted, apart from looking for a report reference in the
// subject.
import { REFERENCE_SOURCE } from "@/lib/reports/reference";
import { MAX_COMMENT_CHARS } from "@/lib/db/schema";

export const MAX_SUBJECT_CHARS = 300;
export const MAX_SENDER_CHARS = 320;

const ADDRESS_PATTERN = /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/;
const REFERENCE_IN_TEXT = new RegExp(REFERENCE_SOURCE, "g");
const MAX_REFERENCES = 5;

/** No control characters except line breaks and tabs; Postgres refuses NUL outright. */
function clean(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

function cut(value: string, max: number): string {
  const characters = Array.from(value);
  return characters.length <= max ? value : `${characters.slice(0, max - 1).join("")}…`;
}

/**
 * The address in a From or To entry, in lower case: `a@b.example` from
 * `Name <A@B.example>` or from the bare address. Null when there is none.
 */
export function emailAddress(entry: string): string | null {
  const bracketed = /<([^<>]*)>\s*$/.exec(entry);
  const candidate = (bracketed ? (bracketed[1] ?? "") : entry).trim().toLowerCase();
  return candidate.length <= MAX_SENDER_CHARS && ADDRESS_PATTERN.test(candidate) ? candidate : null;
}

/** The subject as stored: one line of plain text, cut to size. */
export function subjectLine(subject: string): string {
  return cut(clean(subject).replace(/\s+/g, " ").trim(), MAX_SUBJECT_CHARS);
}

/**
 * The report references a subject cites, in the order they appear, without
 * repeats. Whether any of them is a known report is for the caller to check.
 */
export function referencesIn(subject: string): string[] {
  const found = subject.toUpperCase().match(REFERENCE_IN_TEXT) ?? [];
  return [...new Set(found)].slice(0, MAX_REFERENCES);
}

/** Tags and their contents that are never text, then every remaining tag. */
function withoutMarkup(html: string): string {
  return html
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

/**
 * The message as the report's comment: the plain-text body, cut to the
 * length of a comment. An email with only an HTML body has its tags removed;
 * what is left is still stored and shown as plain text, never as HTML. Null
 * when the email says nothing.
 */
export function messageText(email: { text: string | null; html: string | null }): string | null {
  let text = clean(email.text ?? "").trim();
  if (text === "" && email.html) text = withoutMarkup(clean(email.html)).trim();
  return text === "" ? null : cut(text, MAX_COMMENT_CHARS);
}
