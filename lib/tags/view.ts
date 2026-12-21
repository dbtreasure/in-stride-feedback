import type { TagOrigin } from "@/lib/db/schema";
import { MAX_ATTEMPTS, type JobState } from "@/lib/jobs/schedule";

/**
 * The tagging section of a triage card: plain data, already loaded. Who may
 * see it is decided elsewhere.
 */
export type CardTagging = {
  /** The report's tags: only what a staff member approved or added. */
  tags: CardTag[];
  /** What AI proposed and nobody has decided yet. Not tags. */
  proposals: CardTagProposal[];
  /** Tags from the tag list, seeded or made by staff, that could still be added by hand. */
  available: { id: string; label: string; description: string }[];
  /** The background job that asks AI for proposals. Null when the report has none. */
  job: CardJob | null;
};

export type CardTag = {
  id: string;
  label: string;
  /** Whether a staff member approved an AI proposal or added the tag by hand. */
  origin: TagOrigin;
  /** The staff persona who approved or added it. */
  addedBy: string;
};

export type CardTagProposal = {
  tagId: string;
  label: string;
  /** Why AI proposed it. */
  reason: string;
};

/** What the card says about the job: an attempt in progress counts as waiting. */
export const CARD_JOB_STATES = ["pending", "retrying", "failed", "done"] as const;
export type CardJobState = (typeof CARD_JOB_STATES)[number];

export type CardJob = {
  id: string;
  state: CardJobState;
  /** Attempts started so far, out of `maxAttempts`. */
  attempts: number;
  maxAttempts: number;
  /** ISO 8601 time of the next attempt. Null unless retrying. */
  nextAttemptAt: string | null;
  /** Why the latest attempt failed. Null when it did not. */
  error: string | null;
};

/**
 * The state the card shows for a stored job. A first attempt in progress is
 * still pending; a later attempt in progress is still retrying.
 */
export function cardJobState(job: { state: JobState; attempts: number }): CardJobState {
  if (job.state === "running") return job.attempts > 1 ? "retrying" : "pending";
  return job.state;
}

export function cardJob(job: {
  id: string;
  state: JobState;
  attempts: number;
  runAt: Date;
  lastError: string | null;
}): CardJob {
  const state = cardJobState(job);
  return {
    id: job.id,
    state,
    attempts: job.attempts,
    maxAttempts: MAX_ATTEMPTS,
    nextAttemptAt: job.state === "retrying" ? job.runAt.toISOString() : null,
    error: state === "retrying" || state === "failed" ? job.lastError : null,
  };
}

const JOB_STATE_LABELS: Record<CardJobState, string> = {
  pending: "Pending",
  retrying: "Retrying",
  failed: "Failed",
  done: "Done",
};

export function jobStateLabel(state: CardJobState): string {
  return JOB_STATE_LABELS[state];
}

/** One plain sentence on what the job state means for the person triaging. */
export function jobStateDetail(job: CardJob | null): string {
  if (job === null) return "AI was not asked for tag proposals on this report. Tag it by hand.";
  switch (job.state) {
    case "pending":
      return "AI has not proposed tags yet. You can tag the report by hand meanwhile.";
    case "retrying":
      return `Attempt ${job.attempts} of ${job.maxAttempts} did not succeed. It is tried again when the Inbox is next used after the wait. You can tag the report by hand meanwhile.`;
    case "failed":
      return `All ${job.maxAttempts} attempts failed. Retry it, or tag the report by hand.`;
    case "done":
      return "AI finished proposing tags. Nothing it proposed is a tag until you approve it.";
  }
}

const ORIGIN_LABELS: Record<TagOrigin, string> = {
  proposal: "Proposed by AI, approved by",
  manual: "Added by",
};

/** Who put a tag on the report and how, as the card says it. */
export function tagProvenance(tag: CardTag): string {
  return `${ORIGIN_LABELS[tag.origin]} ${tag.addedBy}`;
}

const SUGGESTION_STATUS_LABELS: Record<CardJobState, string> = {
  pending: "Suggesting…",
  retrying: "Retrying suggestions",
  failed: "Suggestions failed",
  done: "Suggestions ready",
};

/**
 * The job's state in words about the suggestions it makes. A finished job is
 * "Suggestions ready", never "Done": triage is finished by a person.
 */
export function suggestionStatusLabel(job: CardJob | null): string {
  return job === null ? "No AI suggestions" : SUGGESTION_STATUS_LABELS[job.state];
}

/** What still waits for a person, apart from what a person has confirmed. */
export function reviewProgress(counts: { proposals: number; tags: number }): string {
  const waiting =
    counts.proposals === 0
      ? "Nothing awaiting review"
      : `${counts.proposals} ${counts.proposals === 1 ? "suggestion" : "suggestions"} awaiting review`;
  const confirmed =
    counts.tags === 0
      ? "No tags confirmed"
      : `${counts.tags} ${counts.tags === 1 ? "tag" : "tags"} confirmed`;
  return `${waiting} · ${confirmed}`;
}

/** The longest name a staff member may give a new tag. */
export const MAX_TAG_NAME_CHARS = 40;

/** A typed tag name as it would be saved: trimmed, with single spaces. */
export function tidyTagName(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** Whether two tag names are the same tag: case and spacing do not count. */
export function sameTagName(a: string, b: string): boolean {
  return tidyTagName(a).toLowerCase() === tidyTagName(b).toLowerCase();
}
