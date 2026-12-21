/**
 * The kinds of background job the app writes. A kind names its handler in
 * registry.ts. Kept apart from the handlers so that code which only writes a
 * job does not load the code that does the work.
 */
export const PROPOSE_TAGS_JOB = "propose_tags";
/** Sends a report's one receipt. Written only when the report is created. */
export const SEND_RECEIPT_JOB = "send_receipt";
