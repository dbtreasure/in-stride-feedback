import type {
  CommentSource,
  MessageRole,
  PersonaRole,
  ReportRating,
  ReportSource,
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
  /** Staff discussion and support on the card. Never part of anything an attorney is sent. */
  internal: InternalView;
  /** How the report reached us: the feedback prompt, the feedback form, or email. */
  source: ReportSource;
  /** True for an emailed report whose sender matched no known attorney. */
  unknownSender: boolean;
  /** The sender's address and the subject of an emailed report, as received: untrusted plain text. Null otherwise. */
  emailFrom: string | null;
  emailSubject: string | null;
  /** The reference of the original report, when this one is a follow-up. */
  followUpOf: string | null;
  /** The follow-ups received on this report, oldest first. */
  followUps: FollowUpView[];
};

export type FollowUpView = {
  reference: string;
  /** ISO 8601 time the follow-up was received. */
  createdAt: string;
};

/**
 * The internal material on a triage card: the staff thread, the internal
 * upvotes and the escalation, if a triager has asked for one.
 */
export type InternalView = {
  /** Internal comments, oldest first: one thread per card. */
  comments: InternalCommentView[];
  upvotes: InternalUpvotesView;
  /** Null until a triager escalates. It carries no priority. */
  escalation: EscalationView | null;
};

export type InternalCommentView = {
  id: string;
  authorName: string;
  authorRole: PersonaRole;
  body: string;
  /** ISO 8601 time the comment was added. */
  createdAt: string;
};

/** Staff support, counted apart from every customer demand figure. */
export type InternalUpvotesView = {
  tally: number;
  /** Who upvoted, in the order they did. */
  voters: { personaId: string; name: string }[];
};

export type EscalationView = {
  /** The name of the triager who asked. */
  requestedBy: string;
  reason: string;
  /** ISO 8601 time of the request. */
  createdAt: string;
};

/** "1 internal upvote", "2 internal upvotes": never a bare number that could pass for demand. */
export function upvoteTallyLabel(tally: number): string {
  return `${tally} internal ${tally === 1 ? "upvote" : "upvotes"}`;
}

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
export const UNKNOWN_SENDER_LABEL = "Unknown sender";
/** The account warning on an unknown sender's report. */
export const UNKNOWN_SENDER_WARNING =
  "This address matches no known attorney. The report is attributed to no account, counts for no firm, and was sent no receipt.";

const SOURCE_LABELS: Record<ReportSource, string> = {
  prompt: "Feedback prompt",
  form: "Feedback form",
  email: "Email",
};

export function sourceLabel(source: ReportSource): string {
  return SOURCE_LABELS[source];
}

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

export const EMAIL_SENDER_AUTHORSHIP = "Written by the email sender";
export const EMAIL_ATTORNEY_AUTHORSHIP = "Written by the attorney, by email";

/**
 * Who supplied the comment's wording, or null when there is no comment to
 * attribute. An emailed report's words are its sender's: an attorney is named
 * only when the address matched one, never for an unknown sender.
 */
export function authorshipLabel(
  authorship: CommentSource | null,
  origin?: { source: ReportSource; unknownSender: boolean },
): string | null {
  if (authorship === null) return null;
  if (origin?.source === "email") {
    return origin.unknownSender ? EMAIL_SENDER_AUTHORSHIP : EMAIL_ATTORNEY_AUTHORSHIP;
  }
  return AUTHORSHIP_LABELS[authorship];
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

const STAFF_ROLE_LABELS: Record<PersonaRole, string> = {
  attorney: "Attorney",
  triager: "Triager",
  product_owner: "Product owner",
};

/** The role beside an internal comment's author. */
export function authorRoleLabel(role: PersonaRole): string {
  return STAFF_ROLE_LABELS[role];
}
