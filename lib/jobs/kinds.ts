/**
 * The kinds of background job the app writes. A kind names its handler in
 * registry.ts. Kept apart from the handlers so that code which only writes a
 * job does not load the code that does the work.
 */
export const PROPOSE_TAGS_JOB = "propose_tags";
