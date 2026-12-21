// Pure: the cookie in which a browser keeps the report a staff role last had
// open in the Inbox, so that coming back to the Inbox returns to it. It holds
// a report reference and nothing else; the Inbox checks it against the
// reports that exist before using it.
import type { PersonaRole } from "@/lib/db/schema";

/** A report reference as the app issues them. */
const REFERENCE = /^ESQ-[0-9A-Z]{8}$/;

/** A report's own address in the Inbox, as opposed to the Inbox itself or the group review. */
const REPORT_PATH = /^\/inbox\/(ESQ-[0-9A-Z]{8})$/;

/** The cookie's name. Each staff role has its own. */
export function lastReportCookie(role: PersonaRole): string {
  return `in_stride_last_report_${role}`;
}

/** The reference a pathname names when it is a report's own address, else null. */
export function reportInPath(pathname: string): string | null {
  return REPORT_PATH.exec(pathname)?.[1] ?? null;
}

/**
 * The report to open when the Inbox is asked for without naming one: the one
 * remembered, when it is a reference of a report that exists, else the
 * newest. Null when there are no reports.
 */
export function reportToOpen(
  remembered: string | undefined,
  references: readonly string[],
): string | null {
  if (remembered && REFERENCE.test(remembered) && references.includes(remembered)) return remembered;
  return references[0] ?? null;
}
