import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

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
    rating: reportRating("rating").notNull(),
    comment: text("comment"),
    commentSource: commentSource("comment_source"),
    commentedAt: timestamp("commented_at", { withTimezone: true }),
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
