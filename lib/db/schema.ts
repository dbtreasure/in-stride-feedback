import type { LinearFields } from "../linear/fields";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { JOB_STATES } from "../jobs/schedule";

export const REPORT_RATINGS = ["terrible", "not_good", "fine", "great"] as const;
export type ReportRating = (typeof REPORT_RATINGS)[number];

/** Who supplied the comment's wording: a suggestion sent as-is, an edited suggestion, or the attorney's own text. */
export const COMMENT_SOURCES = ["accepted", "edited", "written"] as const;
export type CommentSource = (typeof COMMENT_SOURCES)[number];

export const MAX_COMMENT_CHARS = 4000;

/** How the report reached us. Reports from the feedback prompt and by email arrive in later work. */
export const REPORT_SOURCES = ["prompt", "form", "email"] as const;
export type ReportSource = (typeof REPORT_SOURCES)[number];

export const reportRating = pgEnum("report_rating", REPORT_RATINGS);
export const commentSource = pgEnum("comment_source", COMMENT_SOURCES);
export const reportSource = pgEnum("report_source", REPORT_SOURCES);

export const MESSAGE_ROLES = ["user", "assistant"] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];
export const messageRole = pgEnum("message_role", MESSAGE_ROLES);

/**
 * What the classifier concluded about one Esquire turn. Only the last three
 * can lead to a feedback prompt.
 */
export const TRIGGER_OUTCOMES = [
  "none",
  "incomplete_work",
  "complete_work",
  "correction_begun",
  "complaint",
] as const;
export type TriggerOutcome = (typeof TRIGGER_OUTCOMES)[number];
export const triggerOutcome = pgEnum("trigger_outcome", TRIGGER_OUTCOMES);

/** One suggested comment per rating, written by the classifier. */
export type CommentSuggestions = Record<ReportRating, string>;

/** What a demo persona may do. See docs/adr/0001. */
export const PERSONA_ROLES = ["attorney", "triager", "product_owner"] as const;
export type PersonaRole = (typeof PERSONA_ROLES)[number];
export const personaRole = pgEnum("persona_role", PERSONA_ROLES);

/** A fictional customer firm. Seeded; see lib/demo/data.mjs. */
export const firms = pgTable(
  "firms",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull().unique(),
    /** Current monthly recurring revenue, in US cents. Zero for a trial. */
    monthlyRecurringRevenueCents: integer("monthly_recurring_revenue_cents").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "firms_revenue_not_negative",
      sql`${table.monthlyRecurringRevenueCents} >= 0`,
    ),
  ],
);

/** A fictional attorney at a firm. The address is stored in lower case. */
export const attorneys = pgTable(
  "attorneys",
  {
    id: uuid("id").primaryKey(),
    firmId: uuid("firm_id")
      .notNull()
      .references(() => firms.id),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("attorneys_firm_idx").on(table.firmId)],
);

/**
 * A demo persona: the seeded attorney, triager or product owner a visitor
 * acts as (see GLOSSARY.md). Only the attorney persona is an attorney.
 */
export const personas = pgTable(
  "personas",
  {
    id: text("id").primaryKey(),
    role: personaRole("role").notNull(),
    name: text("name").notNull(),
    attorneyId: uuid("attorney_id").references(() => attorneys.id),
  },
  (table) => [
    check(
      "personas_attorney_matches_role",
      sql`(${table.role} = 'attorney') = (${table.attorneyId} is not null)`,
    ),
  ],
);

/** An Esquire conversation. The browser chooses the id when it starts one. */
export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** Order of arrival across the whole table; only compared within a conversation. */
    position: bigint("position", { mode: "number" })
      .notNull()
      .generatedAlwaysAsIdentity(),
    role: messageRole("role").notNull(),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("messages_conversation_idx").on(table.conversationId, table.position),
  ],
);

/**
 * A task: one piece of work Esquire delivers in a conversation. A correction
 * of that work belongs to the same task (see GLOSSARY.md).
 */
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("tasks_conversation_idx").on(table.conversationId)],
);

/**
 * The trigger record: what the classifier concluded about one Esquire turn
 * and why. Written before any feedback prompt exists, one per message.
 */
export const triggers = pgTable("triggers", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversationId: uuid("conversation_id")
    .notNull()
    .references(() => conversations.id, { onDelete: "cascade" }),
  messageId: uuid("message_id")
    .notNull()
    .unique()
    .references(() => messages.id, { onDelete: "cascade" }),
  taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
  outcome: triggerOutcome("outcome").notNull(),
  reason: text("reason").notNull(),
  suggestions: jsonb("suggestions").$type<CommentSuggestions>(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A feedback prompt: Esquire's unrequested invitation to rate a task. The
 * unique task makes "at most one per task" a rule of the database.
 */
export const feedbackPrompts = pgTable("feedback_prompts", {
  id: uuid("id").primaryKey().defaultRandom(),
  taskId: uuid("task_id")
    .notNull()
    .unique()
    .references(() => tasks.id, { onDelete: "cascade" }),
  triggerId: uuid("trigger_id")
    .notNull()
    .unique()
    .references(() => triggers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A report: one customer submission from Esquire, made of a rating and an
 * optional follow-up comment on that same submission (see GLOSSARY.md).
 */
export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stable, human-readable reference shown to the attorney and staff. */
    reference: text("reference").notNull().unique(),
    /**
     * Chosen by the client once per rating action. A retried request carries
     * the same key, so it finds the existing report instead of creating one.
     */
    submissionKey: text("submission_key").notNull().unique(),
    /** Staff-only pointer to the masked recording, if recording was active at submission. */
    recordingId: uuid("recording_id"),
    acknowledgedBy: text("acknowledged_by").references(() => personas.id),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    potentialUrgency: boolean("potential_urgency").notNull().default(false),
    urgencyReviewed: boolean("urgency_reviewed").notNull().default(false),
    source: reportSource("source").notNull(),
    /**
     * The Esquire conversation the report was made in. Chosen by the browser
     * and unguessable; it is what lets a reload find the saved report.
     */
    conversationId: uuid("conversation_id"),
    /** Who sent the report, and their firm at that moment. */
    attorneyId: uuid("attorney_id").references(() => attorneys.id),
    firmId: uuid("firm_id").references(() => firms.id),
    /** The task a prompt report is about. Form reports have none. */
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    /** The feedback prompt answered. A prompt is answered by at most one report. */
    promptId: uuid("prompt_id")
      .unique()
      .references(() => feedbackPrompts.id, { onDelete: "set null" }),
    /** Null only for a report received by email, which carries no rating. */
    rating: reportRating("rating"),
    comment: text("comment"),
    commentSource: commentSource("comment_source"),
    commentedAt: timestamp("commented_at", { withTimezone: true }),
    evidenceVersion: integer("evidence_version").notNull().default(1), // counts up when a comment arrives; see lib/assessment/evidence.ts
    // Inbound email (ticket 14); see lib/inbound/ingest.ts. All null or false unless the source is email.
    /** The provider's id for the received email. Unique, so a repeated event creates nothing. */
    inboundEmailId: text("inbound_email_id").unique(),
    /** The sender's address and the subject as received: untrusted plain text. */
    emailFrom: text("email_from"),
    emailSubject: text("email_subject"),
    /** True when the sender's address matched no known attorney (see GLOSSARY.md). */
    unknownSender: boolean("unknown_sender").notNull().default(false),
    /** The original report a follow-up cites. The original itself is never changed. */
    followUpOf: uuid("follow_up_of").references((): AnyPgColumn => reports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("reports_conversation_idx").on(table.conversationId, table.createdAt),
    index("reports_firm_idx").on(table.firmId),
    check(
      "reports_comment_complete",
      sql`(${table.comment} is null) = (${table.commentSource} is null) and (${table.comment} is null) = (${table.commentedAt} is null)`,
    ),
    check(
      "reports_comment_length",
      sql`${table.comment} is null or char_length(${table.comment}) between 1 and 4000`,
    ),
    index("reports_follow_up_of_idx").on(table.followUpOf),
    check("reports_rating_unless_email", sql`${table.rating} is not null or ${table.source} = 'email'`),
    check(
      "reports_inbound_email_matches_source",
      sql`(${table.source} = 'email') = (${table.inboundEmailId} is not null) and (${table.source} = 'email' or (${table.emailFrom} is null and ${table.emailSubject} is null and ${table.followUpOf} is null and not ${table.unknownSender}))`,
    ),
    check(
      "reports_unknown_sender_unattributed",
      sql`not ${table.unknownSender} or (${table.attorneyId} is null and ${table.firmId} is null)`,
    ),
    check("reports_follow_up_not_self", sql`${table.followUpOf} is null or ${table.followUpOf} <> ${table.id}`),
  ],
);

export type Report = typeof reports.$inferSelect;
export type Firm = typeof firms.$inferSelect;
export type Attorney = typeof attorneys.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Trigger = typeof triggers.$inferSelect;
export type FeedbackPrompt = typeof feedbackPrompts.$inferSelect;

// ---------------------------------------------------------------------------
// Internal material on a triage card: internal comments, internal upvotes and
// escalations (see GLOSSARY.md). Staff only. Kept in tables of their own, apart
// from the attorney's words in `reports`, so no attorney-facing read can reach
// them by accident.
//
// The length limits in the checks are lib/triage/internal-rules.ts's.
//
// Each row is owned by the report whose triage card it was made on. The owner
// column is nullable and guarded by a "has owner" check so that a feedback
// group or work item can own rows later by adding one more nullable owner
// column and widening that check; no existing row or column is rewritten.
// ---------------------------------------------------------------------------

/** An internal comment: a private message in a triage card's staff thread. */
export const internalComments = pgTable(
  "internal_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id").references(() => reports.id, { onDelete: "cascade" }),
    /** The staff persona who wrote it. */
    personaId: text("persona_id")
      .notNull()
      .references(() => personas.id),
    body: text("body").notNull(),
    /** Order of arrival; the thread reads oldest first. */
    position: bigint("position", { mode: "number" })
      .notNull()
      .generatedAlwaysAsIdentity(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("internal_comments_report_idx").on(table.reportId, table.position),
    check("internal_comments_has_owner", sql`${table.reportId} is not null`),
    check(
      "internal_comments_body_length",
      sql`char_length(${table.body}) between 1 and 4000`,
    ),
  ],
);

/**
 * An internal upvote: one staff persona's support on one triage card. The
 * unique pair makes "one per persona per card" a rule of the database.
 */
export const internalUpvotes = pgTable(
  "internal_upvotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id").references(() => reports.id, { onDelete: "cascade" }),
    personaId: text("persona_id")
      .notNull()
      .references(() => personas.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("internal_upvotes_report_persona_unique").on(table.reportId, table.personaId),
    check("internal_upvotes_has_owner", sql`${table.reportId} is not null`),
  ],
);

/**
 * An escalation: a triager's request, with a reason, for a product owner's
 * prompt review. It records who asked and why and carries no priority. A card
 * is escalated at most once.
 */
export const escalations = pgTable(
  "escalations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id")
      .unique("escalations_report_unique")
      .references(() => reports.id, { onDelete: "cascade" }),
    /** The triager who asked. */
    requestedBy: text("requested_by")
      .notNull()
      .references(() => personas.id),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("escalations_has_owner", sql`${table.reportId} is not null`),
    check(
      "escalations_reason_length",
      sql`char_length(${table.reason}) between 1 and 2000`,
    ),
  ],
);

export type InternalComment = typeof internalComments.$inferSelect;
export type InternalUpvote = typeof internalUpvotes.$inferSelect;
export type Escalation = typeof escalations.$inferSelect;

// ---------------------------------------------------------------------------
// Background jobs and report tags (ticket 06). See docs/adr/0002.
// ---------------------------------------------------------------------------

export const jobState = pgEnum("job_state", JOB_STATES);

/**
 * What a job carries besides its kind and report. A job that reads a report's
 * evidence records the evidence version it read here, so a result computed
 * from superseded evidence can be recognised and discarded.
 */
export type JobPayload = {
  evidenceVersion?: number;
  [key: string]: unknown;
};

/**
 * A background job: slow or fallible work written in the same transaction as
 * the event that causes it. The kind names the handler that does the work.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    /** The report the work is for. Null for work that concerns no one report. */
    reportId: uuid("report_id").references(() => reports.id, { onDelete: "cascade" }),
    payload: jsonb("payload").$type<JobPayload>().notNull().default({}),
    state: jobState("state").notNull().default("pending"),
    /** Attempts started so far, the one in progress included. */
    attempts: integer("attempts").notNull().default(0),
    /** When the job may next be started. */
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    /** When the attempt in progress was claimed. Null unless running. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** Why the latest failed attempt failed. For staff, never for an attorney. */
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("jobs_due_idx").on(table.state, table.runAt),
    index("jobs_report_idx").on(table.reportId, table.kind, table.createdAt),
    check("jobs_attempts_not_negative", sql`${table.attempts} >= 0`),
  ],
);

/** The small seeded list a report's tags are chosen from. See lib/tags/catalog.mjs. */
export const tags = pgTable("tags", {
  id: text("id").primaryKey(),
  label: text("label").notNull().unique(),
  /** What the tag means, shown to staff and to the model that proposes tags. */
  description: text("description").notNull(),
  position: integer("position").notNull(),
});

/** How an approved tag came to be on a report. */
export const TAG_ORIGINS = ["proposal", "manual"] as const;
export type TagOrigin = (typeof TAG_ORIGINS)[number];
export const tagOrigin = pgEnum("tag_origin", TAG_ORIGINS);

/**
 * A report's tags: only what a staff member approved or added by hand. An AI
 * suggestion is never here until someone approves it (see GLOSSARY.md).
 */
export const reportTags = pgTable(
  "report_tags",
  {
    reportId: uuid("report_id")
      .notNull()
      .references(() => reports.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id),
    origin: tagOrigin("origin").notNull(),
    /** The staff persona who approved or added it. */
    addedBy: text("added_by")
      .notNull()
      .references(() => personas.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.reportId, table.tagId] })],
);

/** What became of a proposed tag. Only a staff member moves it on from proposed. */
export const TAG_PROPOSAL_STATUSES = ["proposed", "approved", "dismissed"] as const;
export type TagProposalStatus = (typeof TAG_PROPOSAL_STATUSES)[number];
export const tagProposalStatus = pgEnum("tag_proposal_status", TAG_PROPOSAL_STATUSES);

/**
 * A tag AI proposed for a report, with its reason. Stored apart from the
 * report's tags. A decided proposal is kept, so a later AI run can neither
 * undo an approval nor propose again what a staff member dismissed.
 */
export const tagProposals = pgTable(
  "tag_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id")
      .notNull()
      .references(() => reports.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id),
    reason: text("reason").notNull(),
    status: tagProposalStatus("status").notNull().default("proposed"),
    /** The job that produced it, and the evidence version that job read. */
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    evidenceVersion: integer("evidence_version"),
    decidedBy: text("decided_by").references(() => personas.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("tag_proposals_report_tag_unique").on(table.reportId, table.tagId),
    check(
      "tag_proposals_decision_complete",
      sql`(${table.status} = 'proposed') = (${table.decidedBy} is null) and (${table.decidedBy} is null) = (${table.decidedAt} is null)`,
    ),
  ],
);

export type Job = typeof jobs.$inferSelect;
export type Tag = typeof tags.$inferSelect;
export type ReportTag = typeof reportTags.$inferSelect;
export type TagProposal = typeof tagProposals.$inferSelect;

// ---------------------------------------------------------------------------
// Receipts (ticket 13). See GLOSSARY.md and docs/adr/0003.
// ---------------------------------------------------------------------------

/**
 * How far a receipt has got. `delivered` and `bounced` are only ever written
 * from the email provider's signed webhook. `delivered` means the recipient's
 * mail server took the message, nothing more. `not_sent` means the app chose
 * not to send (see `notSentReason`). A receipt whose job ran out of attempts
 * stays `queued` here; the card reads that from the job and shows it as failed.
 */
export const RECEIPT_STATES = ["queued", "accepted", "delivered", "bounced", "not_sent"] as const;
export type ReceiptState = (typeof RECEIPT_STATES)[number];
export const receiptState = pgEnum("receipt_state", RECEIPT_STATES);

/** Why a receipt was not sent: a setting it needs is not configured. */
export const RECEIPT_NOT_SENT_REASONS = ["no_test_inbox", "no_inbound_address"] as const;
export type ReceiptNotSentReason = (typeof RECEIPT_NOT_SENT_REASONS)[number];

/**
 * A receipt: the single thank-you email for a report. The unique report makes
 * "one receipt per report" a rule of the database.
 */
export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id")
      .notNull()
      .unique("receipts_report_unique")
      .references(() => reports.id, { onDelete: "cascade" }),
    state: receiptState("state").notNull().default("queued"),
    /** The provider's id for the email, known once it accepted it. Webhook events name it. */
    providerEmailId: text("provider_email_id").unique("receipts_provider_email_unique"),
    notSentReason: text("not_sent_reason").$type<ReceiptNotSentReason>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "receipts_provider_email_matches_state",
      sql`(${table.state} in ('accepted', 'delivered', 'bounced')) = (${table.providerEmailId} is not null)`,
    ),
    check(
      "receipts_not_sent_reason_matches_state",
      sql`(${table.state} = 'not_sent') = (${table.notSentReason} is not null)`,
    ),
  ],
);

export type Receipt = typeof receipts.$inferSelect;

// ---------------------------------------------------------------------------
// Feedback groups (ticket 08). What AI proposes is kept in `group_proposals`,
// apart from what a staff member decided in `report_groupings`: no report is
// in a feedback group, and none stands alone, until a staff member says so.
// ---------------------------------------------------------------------------

/** A group AI suggested is a proposal until a staff member approves it. */
export const FEEDBACK_GROUP_STATUSES = ["proposed", "approved"] as const;
export type FeedbackGroupStatus = (typeof FEEDBACK_GROUP_STATUSES)[number];
export const feedbackGroupStatus = pgEnum("feedback_group_status", FEEDBACK_GROUP_STATUSES);

/** A feedback group: reports describing the same underlying problem (see GLOSSARY.md). */
export const feedbackGroups = pgTable(
  "feedback_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull().unique(),
    dissolvedAt: timestamp("dissolved_at", { withTimezone: true }),
    status: feedbackGroupStatus("status").notNull().default("proposed"),
    /**
     * True only for a group written by the rehearsal seed, which approves it
     * without any AI run or staff decision. Such a group proves nothing about
     * classification and is labelled wherever it is shown.
     */
    rehearsal: boolean("rehearsal").notNull().default(false),
    /** The staff persona who first approved it. */
    approvedBy: text("approved_by").references(() => personas.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("feedback_groups_title_length", sql`char_length(${table.title}) between 1 and 120`),
    check(
      "feedback_groups_approval_complete",
      sql`(${table.status} = 'approved') = (${table.approvedBy} is not null) and (${table.approvedBy} is null) = (${table.approvedAt} is null)`,
    ),
  ],
);

/** How a report's grouping was decided: by approving AI's proposal, or by hand. */
export const GROUPING_ORIGINS = ["proposal", "manual"] as const;
export type GroupingOrigin = (typeof GROUPING_ORIGINS)[number];
export const groupingOrigin = pgEnum("grouping_origin", GROUPING_ORIGINS);

/**
 * Where a staff member put a report: in a feedback group, or standing alone
 * (no group). A report has at most one row, and none until a staff member
 * decides. Counts of reports, firms and revenue read only this table.
 */
export const reportGroupings = pgTable(
  "report_groupings",
  {
    reportId: uuid("report_id")
      .primaryKey()
      .references(() => reports.id, { onDelete: "cascade" }),
    /** Null when the report stands alone. */
    groupId: uuid("group_id").references(() => feedbackGroups.id, { onDelete: "cascade" }),
    origin: groupingOrigin("origin").notNull(),
    /** The staff persona who decided. */
    decidedBy: text("decided_by")
      .notNull()
      .references(() => personas.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("report_groupings_group_idx").on(table.groupId)],
);

/**
 * What became of AI's proposal for a report. `held` is a staff member's
 * decision to keep the report out of the proposed group for now; it stays
 * listed under that group as held for review.
 */
export const GROUP_PROPOSAL_STATUSES = ["proposed", "approved", "held", "dismissed"] as const;
export type GroupProposalStatus = (typeof GROUP_PROPOSAL_STATUSES)[number];
export const groupProposalStatus = pgEnum("group_proposal_status", GROUP_PROPOSAL_STATUSES);

/**
 * AI's proposal for one report: a feedback group (existing, or new and itself
 * still a proposal) or standing alone, with its reason, and the report it
 * looks like a duplicate of, if any. One row per report; a later AI run
 * replaces it only while no staff member has decided it.
 */
export const groupProposals = pgTable(
  "group_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id")
      .notNull()
      .unique()
      .references(() => reports.id, { onDelete: "cascade" }),
    /** Null when AI proposed that the report stand alone. */
    groupId: uuid("group_id").references(() => feedbackGroups.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    /** The earlier report this one looks like a duplicate of, and why. */
    duplicateOfReportId: uuid("duplicate_of_report_id").references(() => reports.id, {
      onDelete: "set null",
    }),
    duplicateReason: text("duplicate_reason"),
    status: groupProposalStatus("status").notNull().default("proposed"),
    /** The job that produced it, and the evidence version that job read. */
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    evidenceVersion: integer("evidence_version"),
    decidedBy: text("decided_by").references(() => personas.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("group_proposals_group_idx").on(table.groupId),
    check(
      "group_proposals_decision_complete",
      sql`(${table.status} = 'proposed') = (${table.decidedBy} is null) and (${table.decidedBy} is null) = (${table.decidedAt} is null)`,
    ),
  ],
);

export type FeedbackGroup = typeof feedbackGroups.$inferSelect;
export type ReportGrouping = typeof reportGroupings.$inferSelect;
export type GroupProposal = typeof groupProposals.$inferSelect;

// ---------------------------------------------------------------------------
// The Kanban: where a work item stands on the internal roadmap (ticket 10).
// ---------------------------------------------------------------------------

/**
 * The lanes a placement can name. A work item with no placement is in Needs
 * decision. A product owner chooses the first three; `in_progress` and
 * `completed` are set only from delivery status (the linked Linear issue's,
 * from ticket 12), never from the board.
 */
export const PLACEMENT_LANES = ["not_now", "backlog", "to_do", "in_progress", "completed"] as const;
export type PlacementLane = (typeof PLACEMENT_LANES)[number];
export const placementLane = pgEnum("placement_lane", PLACEMENT_LANES);

/**
 * Where a work item stands: a feedback group or a report that stands alone
 * (exactly one owner). `savedLane` is the confirmed placement every staff
 * member sees. `draftLane` is a placement the product owner has made but not
 * confirmed: only the product owner is ever shown it. A row has at least one
 * of the two; a work item with neither has no row.
 */
export const workItemPlacements = pgTable(
  "work_item_placements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .unique()
      .references(() => feedbackGroups.id, { onDelete: "cascade" }),
    reportId: uuid("report_id")
      .unique()
      .references(() => reports.id, { onDelete: "cascade" }),
    savedLane: placementLane("saved_lane"),
    draftLane: placementLane("draft_lane"),
    /** The product owner who last placed it. */
    placedBy: text("placed_by")
      .notNull()
      .references(() => personas.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "work_item_placements_one_owner",
      sql`(${table.groupId} is null) <> (${table.reportId} is null)`,
    ),
    check(
      "work_item_placements_has_lane",
      sql`${table.savedLane} is not null or ${table.draftLane} is not null`,
    ),
    check(
      "work_item_placements_draft_is_planned",
      sql`${table.draftLane} is null or ${table.draftLane} in ('backlog', 'to_do')`,
    ),
  ],
);

export type WorkItemPlacement = typeof workItemPlacements.$inferSelect;

// ---- Ticket 11: prioritization profiles (keep this block contiguous) ----

/** The prioritization profiles a product owner can apply to the Kanban. */
export const RANKING_PROFILES = ["reach", "revenue"] as const;
export type RankingProfile = (typeof RANKING_PROFILES)[number];

/**
 * The place a prioritization profile gave a work item when the product owner
 * applied it: which profile, and the item's position in that profile's
 * ordering (1 is first). A work item has a row only while its confirmed lane
 * is the one the profile gave it. A draft placement leaves the row alone, so
 * discarding the draft restores everything; confirming a placement made by
 * hand, holding the item or returning it to Needs decision removes the row,
 * and that is how a later preview knows to leave the item where the owner put
 * it.
 */
export const workItemRankings = pgTable(
  "work_item_rankings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .unique()
      .references(() => feedbackGroups.id, { onDelete: "cascade" }),
    reportId: uuid("report_id")
      .unique()
      .references(() => reports.id, { onDelete: "cascade" }),
    profile: text("profile", { enum: RANKING_PROFILES }).notNull(),
    position: integer("position").notNull(),
    /** The product owner who applied the profile. */
    appliedBy: text("applied_by")
      .notNull()
      .references(() => personas.id),
    appliedAt: timestamp("applied_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "work_item_rankings_one_owner",
      sql`(${table.groupId} is null) <> (${table.reportId} is null)`,
    ),
    check(
      "work_item_rankings_profile_known",
      sql`${table.profile} in ('reach', 'revenue')`,
    ),
    check("work_item_rankings_position_positive", sql`${table.position} > 0`),
  ],
);

export type WorkItemRanking = typeof workItemRankings.$inferSelect;

// ---------------------------------------------------------------------------
// The Linear handoff: one draft per work item, and the Linear issue it became
// (ticket 12).
// ---------------------------------------------------------------------------

/**
 * Where a draft stands.
 * - `draft`: never sent.
 * - `rejected`: Linear definitely refused the last attempt, so no issue
 *   exists. The draft is intact and can be edited and tried again.
 * - `unconfirmed`: the last attempt may have reached Linear (a timeout, a
 *   dropped connection): whether an issue exists is not known. Nothing is
 *   claimed; the next attempt asks Linear for the draft's id first.
 * - `linked`: Linear returned the issue.
 */
export const LINEAR_DRAFT_STATUSES = ["draft", "rejected", "unconfirmed", "linked"] as const;
export type LinearDraftStatus = (typeof LINEAR_DRAFT_STATUSES)[number];
export const linearDraftStatus = pgEnum("linear_draft_status", LINEAR_DRAFT_STATUSES);

/**
 * The draft of the Linear issue for one work item: a feedback group or a
 * report that stands alone (exactly one owner).
 *
 * `id` is fixed when the draft is made, before anything is sent, and is sent
 * to Linear as the issue's own id. After a failed attempt the app looks the
 * issue up by this id before trying again, so a retry never makes a second
 * issue. The issue columns are filled only from what Linear returned.
 *
 * Until it is linked, `title`, `description` and `priority` are the product
 * owner's wording. Once linked they are what Linear holds, read from its
 * answer, never what the draft said. If the issue turned out to exist
 * already (an unconfirmed attempt that had succeeded) and the owner had since
 * edited the draft, those edits were not sent: they are kept in the
 * `unapplied` columns so nothing is lost and nothing false is claimed.
 */
export const linearDrafts = pgTable(
  "linear_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .unique()
      .references(() => feedbackGroups.id, { onDelete: "cascade" }),
    reportId: uuid("report_id")
      .unique()
      .references(() => reports.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull(),
    /** Linear's scale: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
    priority: integer("priority").notNull().default(0),
    fields: jsonb("fields").$type<LinearFields>().notNull().default({}),
    status: linearDraftStatus("status").notNull().default("draft"),
    /** The owner's later edits that Linear does not hold. All null unless such edits exist. */
    unappliedTitle: text("unapplied_title"),
    unappliedDescription: text("unapplied_description"),
    unappliedPriority: integer("unapplied_priority"),
    /** How many times creating the issue was started. */
    attempts: integer("attempts").notNull().default(0),
    /** What the last attempt came to, in words safe to show. */
    lastError: text("last_error"),
    /** The issue's identifier in Linear, such as CORE-141. */
    issueIdentifier: text("issue_identifier"),
    issueUrl: text("issue_url"),
    /** The issue's status in Linear when last read: its name and its type. */
    issueStateName: text("issue_state_name"),
    issueStateType: text("issue_state_type"),
    linkedAt: timestamp("linked_at", { withTimezone: true }),
    /** When the issue's status was last read from Linear. */
    statusCheckedAt: timestamp("status_checked_at", { withTimezone: true }),
    /** The product owner who made the draft. */
    createdBy: text("created_by")
      .notNull()
      .references(() => personas.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("linear_drafts_one_owner", sql`(${table.groupId} is null) <> (${table.reportId} is null)`),
    check("linear_drafts_priority_range", sql`${table.priority} between 0 and 4`),
    check(
      "linear_drafts_unapplied_only_when_linked",
      sql`${table.status} = 'linked' or (${table.unappliedTitle} is null and ${table.unappliedDescription} is null and ${table.unappliedPriority} is null)`,
    ),
    check(
      "linear_drafts_linked_has_issue",
      sql`(${table.status} = 'linked') = (${table.issueIdentifier} is not null) and (${table.issueIdentifier} is null) = (${table.issueUrl} is null) and (${table.issueIdentifier} is null) = (${table.linkedAt} is null)`,
    ),
  ],
);

export type LinearDraft = typeof linearDrafts.$inferSelect;

export const linearReportLinks = pgTable("linear_report_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  reportId: uuid("report_id").notNull().references(() => reports.id, { onDelete: "cascade" }),
  draftId: uuid("draft_id").notNull().references(() => linearDrafts.id, { onDelete: "cascade" }),
  needsComment: boolean("needs_comment").notNull().default(false),
  commentedAt: timestamp("commented_at", { withTimezone: true }),
}, t => [unique().on(t.reportId, t.draftId)]);

export const groupVotes = pgTable("group_votes", {
  groupId: uuid("group_id").notNull().references(() => feedbackGroups.id, { onDelete: "cascade" }),
  personaId: text("persona_id").notNull().references(() => personas.id),
}, t => [primaryKey({ columns: [t.groupId, t.personaId] })]);

export const groupNotes = pgTable("group_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  groupId: uuid("group_id").notNull().references(() => feedbackGroups.id, { onDelete: "cascade" }),
  personaId: text("persona_id").notNull().references(() => personas.id),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
