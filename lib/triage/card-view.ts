import type {
  CommentSource,
  MessageRole,
  ReportRating,
  TriggerOutcome,
} from "@/lib/db/schema";

/**
 * What a triage card shows about one report: plain data, already loaded.
 * Who may see it and where it comes from are decided elsewhere.
 */
export type TriageCardView = {
  reference: string;
  /** Null for a report that carries no rating, such as one received by email. */
  rating: ReportRating | null;
  /** ISO 8601 time the report was created. */
  createdAt: string;
  /** The attorney who sent the report. Null when it is attributed to nobody. */
  customerName: string | null;
  /** Their firm when they sent it. Null when the report is attributed to no firm. */
  firmName: string | null;
  comment: string | null;
  /** Who supplied the comment's wording. Null exactly when there is no comment. */
  commentAuthorship: CommentSource | null;
  /** The conversation excerpt, oldest first. Empty when the report has no conversation. */
  excerpt: TriageCardMessage[];
  /** The trigger recorded before the attorney responded. Null when no feedback prompt led to the report. */
  trigger: TriageCardTrigger | null;
};

export type TriageCardMessage = {
  id: string;
  role: MessageRole;
  content: string;
  /** True for the message that earned the feedback prompt. */
  earnedPrompt: boolean;
};

export type TriageCardTrigger = {
  outcome: TriggerOutcome;
  reason: string;
};

export const NO_RATING_LABEL = "No rating";
export const NO_COMMENT_LABEL = "No comment";
export const NO_CUSTOMER_LABEL = "Not attributed";
export const NO_FIRM_LABEL = "No firm";
export const UNPROMPTED_REASON =
  "Esquire did not ask. The attorney sent this report unprompted.";

const RATING_LABELS: Record<ReportRating, string> = {
  terrible: "Terrible",
  not_good: "Not good",
  fine: "Fine",
  great: "Great",
};

const AUTHORSHIP_LABELS: Record<CommentSource, string> = {
  accepted: "Suggested by Esquire, sent unchanged",
  edited: "Suggested by Esquire, edited by the attorney",
  written: "Written by the attorney",
};

const TRIGGER_OUTCOME_LABELS: Record<TriggerOutcome, string> = {
  complete_work: "Esquire delivered complete work",
  incomplete_work: "Esquire delivered work that looked incomplete",
  correction_begun: "Esquire began a correction",
  complaint: "The attorney complained",
  none: "Nothing called for a prompt",
};

const ROLE_LABELS: Record<MessageRole, string> = {
  user: "Attorney",
  assistant: "Esquire",
};

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export function ratingLabel(rating: ReportRating | null): string {
  return rating === null ? NO_RATING_LABEL : RATING_LABELS[rating];
}

/** The customer as the card names them; the Inbox uses the same words for nobody. */
export function customerLabel(customerName: string | null): string {
  return customerName ?? NO_CUSTOMER_LABEL;
}

export function firmLabel(firmName: string | null): string {
  return firmName ?? NO_FIRM_LABEL;
}

/** Who supplied the comment's wording, or null when there is no comment to attribute. */
export function authorshipLabel(authorship: CommentSource | null): string | null {
  return authorship === null ? null : AUTHORSHIP_LABELS[authorship];
}

/** The comment as the card shows it: the attorney's words, or a plain "No comment". */
export function commentLabel(comment: string | null): string {
  return comment === null ? NO_COMMENT_LABEL : comment;
}

export function triggerOutcomeLabel(outcome: TriggerOutcome): string {
  return TRIGGER_OUTCOME_LABELS[outcome];
}

/** Who is speaking in the conversation excerpt. */
export function roleLabel(role: MessageRole): string {
  return ROLE_LABELS[role];
}

/** The "why Esquire asked" section: the recorded outcome and reason, or that nobody asked. */
export function whyEsquireAsked(trigger: TriageCardTrigger | null): {
  outcome: string | null;
  reason: string;
} {
  if (trigger === null) return { outcome: null, reason: UNPROMPTED_REASON };
  return { outcome: triggerOutcomeLabel(trigger.outcome), reason: trigger.reason };
}

/**
 * The created time in UTC, written the same on the server and in any browser
 * so the card never differs between the two.
 */
export function createdLabel(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "Time unknown";
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
}
