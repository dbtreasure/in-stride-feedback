import type { WorkItem } from "@/lib/kanban/view";
import { cutAtWord } from "@/lib/reports/title";

export const MAX_DRAFT_TITLE_CHARS = 180;
export const MAX_DRAFT_DESCRIPTION_CHARS = 8000;
export const MAX_LINEAR_SELECTIONS = 50;
/** A long comment is quoted up to here; the whole of it stays on its report. */
const MAX_QUOTE_CHARS = 400;
/** Room kept for the closing note when the list of reports has to be cut short. */
const NOTE_ROOM = 80;

/** What one report contributes to a draft: its reference and the attorney's own words. */
export interface DraftEvidence {
  reference: string;
  /** The attorney's comment. Null when the report is a rating alone. */
  comment: string | null;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function quote(comment: string | null): string {
  const text = (comment ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "rating only, no comment.";
  const shown = text.length > MAX_QUOTE_CHARS ? `${text.slice(0, MAX_QUOTE_CHARS - 1).trimEnd()}…` : text;
  return `“${shown}”`;
}

/**
 * The first wording of a work item's Linear draft, for the product owner to
 * edit. Everything in it is customer-facing evidence already on the work
 * item: its title, how many reports and distinct firms stand behind it, each
 * report's reference and the attorney's own comment. Nothing is invented, and
 * no priority is proposed.
 *
 * It takes nothing else on purpose. Internal comments, internal upvotes and
 * escalations are never passed in, and neither are firm or attorney names or
 * revenue: those stay in In Stride.
 */
export function draftContent(
  item: Pick<WorkItem, "fullTitle" | "kind"> & { counts: Pick<WorkItem["counts"], "reports" | "firms"> },
  evidence: readonly DraftEvidence[],
): { title: string; description: string } {
  const firms =
    item.counts.firms === 0
      ? "no known firm"
      : item.kind === "group"
        ? plural(item.counts.firms, "distinct firm")
        : plural(item.counts.firms, "firm");
  const lines = [
    item.kind === "group"
      ? `From In Stride: a feedback group of ${plural(item.counts.reports, "report")} from ${firms}.`
      : `From In Stride: ${plural(item.counts.reports, "report")} from ${firms}.`,
    "",
    item.kind === "group" ? "What customers reported:" : "What the customer reported:",
  ];
  let length = lines.join("\n").length;
  let listed = 0;
  for (const report of evidence) {
    const line = `- ${report.reference}: ${quote(report.comment)}`;
    if (length + 1 + line.length > MAX_DRAFT_DESCRIPTION_CHARS - NOTE_ROOM) break;
    lines.push(line);
    length += 1 + line.length;
    listed += 1;
  }
  if (listed < evidence.length) {
    lines.push(`- and ${plural(evidence.length - listed, "more report")}, listed on the work item in In Stride.`);
  }
  return {
    // The title in full, never the board's short one; cut only at the real limit.
    title: cutAtWord(item.fullTitle, MAX_DRAFT_TITLE_CHARS),
    description: lines.join("\n"),
  };
}
