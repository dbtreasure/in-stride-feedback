import { and, asc, desc, eq, inArray, lte } from "drizzle-orm";
import {
  PROMPTING_OUTCOMES,
  type Classifier,
} from "@/lib/ai/classifier";
import type { Db } from "@/lib/db/client";
import {
  conversations,
  feedbackPrompts,
  messages,
  reports,
  tasks,
  triggers,
  type CommentSuggestions,
  type Message,
  type MessageRole,
  type ReportRating,
  type TriggerOutcome,
} from "@/lib/db/schema";

/** How much of a conversation the classifier is shown. */
const CLASSIFIER_MESSAGE_WINDOW = 30;
const MAX_TASK_TITLE_CHARS = 120;

/** What the attorney's browser is told about a feedback prompt. */
export interface PromptView {
  id: string;
  /** The Esquire message the prompt sits under. */
  messageId: string;
  taskTitle: string;
  /** Whether the prompt follows finished work or the start of a correction. */
  about: "work" | "original_work";
  /**
   * The suggested comment for each rating, offered in the comment box once
   * the attorney has rated. The classifier's reason is never included.
   */
  suggestions: CommentSuggestions | null;
  /** The report already made from this prompt, if any. */
  report: { reference: string; rating: ReportRating } | null;
}

export async function ensureConversation(db: Db, id: string): Promise<void> {
  await db.insert(conversations).values({ id }).onConflictDoNothing();
}

/**
 * Stores one message. Sending the same message id again changes nothing, so a
 * retried request does not duplicate the attorney's words.
 */
export async function appendMessage(
  db: Db,
  input: { id: string; conversationId: string; role: MessageRole; content: string },
): Promise<void> {
  await ensureConversation(db, input.conversationId);
  await db.insert(messages).values(input).onConflictDoNothing();
}

export async function listMessages(
  db: Db,
  conversationId: string,
): Promise<Message[]> {
  return db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.position));
}

async function promptViewForTrigger(
  db: Db,
  triggerId: string,
): Promise<PromptView | null> {
  const [row] = await db
    .select({
      id: feedbackPrompts.id,
      messageId: triggers.messageId,
      taskTitle: tasks.title,
      outcome: triggers.outcome,
      suggestions: triggers.suggestions,
      reference: reports.reference,
      rating: reports.rating,
    })
    .from(feedbackPrompts)
    .innerJoin(triggers, eq(triggers.id, feedbackPrompts.triggerId))
    .innerJoin(tasks, eq(tasks.id, feedbackPrompts.taskId))
    .leftJoin(reports, eq(reports.promptId, feedbackPrompts.id))
    .where(eq(feedbackPrompts.triggerId, triggerId));
  if (!row) return null;
  return {
    id: row.id,
    messageId: row.messageId,
    taskTitle: row.taskTitle,
    about: row.outcome === "correction_begun" ? "original_work" : "work",
    suggestions: row.suggestions,
    report:
      row.reference && row.rating
        ? { reference: row.reference, rating: row.rating }
        : null,
  };
}

/** Recover the original invitation if a later complaint concerns that same
 * task. This never issues a prompt or returns a previously answered one. */
export async function openPromptForReply(
  db: Db,
  conversationId: string,
  replyId: string,
): Promise<PromptView | null> {
  const [existing] = await db
    .select({ triggerId: feedbackPrompts.triggerId })
    .from(triggers)
    .innerJoin(feedbackPrompts, eq(feedbackPrompts.taskId, triggers.taskId))
    .where(and(eq(triggers.conversationId, conversationId), eq(triggers.messageId, replyId)));
  if (!existing) return null;
  const prompt = await promptViewForTrigger(db, existing.triggerId);
  return prompt?.report ? null : prompt;
}

/** Another request classified the same turn first. */
class TurnAlreadyDecided extends Error {}

export interface ClassifiedTurn {
  /** Null when there was no Esquire turn to classify. */
  outcome: TriggerOutcome | null;
  /** The feedback prompt this turn produced, if it produced one. */
  prompt: PromptView | null;
}

/**
 * Classifies the specified Esquire turn (the latest one for older clients)
 * and decides whether it earns a feedback prompt.
 *
 * The trigger record is written first, with the classifier's reason. A prompt
 * follows only for an outcome that warrants one, and only if the task has
 * never had one: the database refuses a second prompt for a task. Classifying
 * the same turn again returns what was decided the first time.
 */
export async function classifyLatestTurn(
  db: Db,
  classifier: Classifier,
  conversationId: string,
  replyId?: string,
): Promise<ClassifiedTurn> {
  const [latest] = await db
    .select()
    .from(messages)
    .where(and(
      eq(messages.conversationId, conversationId),
      replyId ? eq(messages.id, replyId) : undefined,
    ))
    .orderBy(desc(messages.position))
    .limit(1);
  if (!latest || latest.role !== "assistant") {
    return { outcome: null, prompt: null };
  }

  const alreadyDecided = async (): Promise<ClassifiedTurn | null> => {
    const [existing] = await db
      .select()
      .from(triggers)
      .where(eq(triggers.messageId, latest.id));
    return existing
      ? {
          outcome: existing.outcome,
          prompt: await promptViewForTrigger(db, existing.id),
        }
      : null;
  };

  const decided = await alreadyDecided();
  if (decided) return decided;

  // Later messages may already be stored while the previous check finishes.
  const history = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(and(
      eq(messages.conversationId, conversationId),
      lte(messages.position, latest.position),
    ))
    .orderBy(desc(messages.position))
    .limit(CLASSIFIER_MESSAGE_WINDOW);
  const knownTasks = await db
    .select()
    .from(tasks)
    .where(eq(tasks.conversationId, conversationId))
    .orderBy(asc(tasks.createdAt));
  const prompted = new Set(
    knownTasks.length === 0
      ? []
      : (
          await db
            .select({ taskId: feedbackPrompts.taskId })
            .from(feedbackPrompts)
            .where(
              inArray(
                feedbackPrompts.taskId,
                knownTasks.map((task) => task.id),
              ),
            )
        ).map((row) => row.taskId),
  );

  // The model call happens outside any transaction.
  const result = await classifier.classifyTurn({
    messages: history.reverse(),
    tasks: knownTasks.map((task) => ({
      id: task.id,
      title: task.title,
      prompted: prompted.has(task.id),
    })),
  });

  const triggerId = await db.transaction(async (tx) => {
    let taskId: string | null = null;
    if (result.outcome !== "none") {
      const named = knownTasks.find((task) => task.id === result.taskId);
      const title = result.newTaskTitle?.trim().slice(0, MAX_TASK_TITLE_CHARS);
      if (named) {
        taskId = named.id;
      } else if (result.outcome === "correction_begun" || result.outcome === "complaint") {
        // These are about work already delivered. Without a named task, the
        // most recent one is the work in question.
        taskId = knownTasks.at(-1)?.id ?? null;
      }
      if (!taskId) {
        const [created] = await tx
          .insert(tasks)
          .values({ conversationId, title: title || "Untitled work" })
          .returning({ id: tasks.id });
        taskId = created?.id ?? null;
      }
    }

    // The trigger record comes first. If another request classified this
    // turn in the meantime, its decision stands and nothing more is written.
    const [trigger] = await tx
      .insert(triggers)
      .values({
        conversationId,
        messageId: latest.id,
        taskId,
        outcome: result.outcome,
        reason: result.reason.trim() || "No reason given.",
        suggestions: result.suggestions,
      })
      .onConflictDoNothing({ target: triggers.messageId })
      .returning({ id: triggers.id });
    // Throwing undoes the task this transaction may have created.
    if (!trigger) throw new TurnAlreadyDecided();

    if (taskId && PROMPTING_OUTCOMES.includes(result.outcome)) {
      // One automatic prompt per task: a second insert is simply ignored.
      await tx
        .insert(feedbackPrompts)
        .values({ taskId, triggerId: trigger.id })
        .onConflictDoNothing({ target: feedbackPrompts.taskId });
    }
    return trigger.id;
  }).catch((error: unknown) => {
    if (error instanceof TurnAlreadyDecided) return null;
    throw error;
  });

  if (!triggerId) {
    return (await alreadyDecided()) ?? { outcome: null, prompt: null };
  }
  return {
    outcome: result.outcome,
    prompt: await promptViewForTrigger(db, triggerId),
  };
}
