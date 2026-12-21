/**
 * The kinds of background job the app writes. A kind names its handler in
 * registry.ts. Kept apart from the handlers so that code which only writes a
 * job does not load the code that does the work.
 */
export const PROPOSE_TAGS_JOB = "propose_tags";
/** Asks AI which feedback group a report belongs to, if any. */
export const PROPOSE_GROUP_JOB = "propose_group";

/**
 * The kinds that assess a report from its evidence. Each is written again
 * when the evidence changes (lib/assessment/evidence.ts). A kind that must
 * run once per report, such as a receipt, does not belong here.
 */
export const ASSESSMENT_JOB_KINDS: readonly string[] = [PROPOSE_TAGS_JOB, PROPOSE_GROUP_JOB];

/** Sends a report's one receipt. Written only when the report is created. */
export const SEND_RECEIPT_JOB = "send_receipt";

/** Add the reference of one additional report to an existing Linear issue. */
export const LINEAR_REPORT_COMMENT_JOB = "linear_report_comment";
