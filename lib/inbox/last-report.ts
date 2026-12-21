// Pure: the cookie in which a browser keeps the report a staff role last had
// open in the Inbox, so that coming back to the Inbox returns to it. It holds
// a report reference and nothing else; the Inbox checks it against the
// reports that exist before using it.
import type { PersonaRole } from "@/lib/db/schema";
import { REFERENCE_PATTERN } from "@/lib/reports/reference";

const REPORT_PATH_PREFIX = "/inbox/";

/** The cookie's name. Each staff role has its own. */
export function lastReportCookie(role: PersonaRole): string {
  return `in_stride_last_report_${role}`;
}

/** The reference a pathname names when it is a report's own address, else null. */
export function reportInPath(pathname: string): string | null {
  if (!pathname.startsWith(REPORT_PATH_PREFIX)) return null;
  const reference = pathname.slice(REPORT_PATH_PREFIX.length);
  return REFERENCE_PATTERN.test(reference) ? reference : null;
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
  if (remembered && REFERENCE_PATTERN.test(remembered) && references.includes(remembered)) return remembered;
  return references[0] ?? null;
}
