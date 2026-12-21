// Feedback prompt timing against the real local Postgres, with a scripted
// classifier in place of the model. Removes only the conversations it made.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Classifier, ClassifierInput, ClassifierResult } from "@/lib/ai/classifier";
import { connect, type DbHandle } from "@/lib/db/client";
import {
  conversations,
  feedbackPrompts,
  reports,
  tasks,
  triggers,
  type TriggerOutcome,
} from "@/lib/db/schema";
import {
  getLatestFormReport,
  InvalidReportInputError,
  saveRating,
} from "@/lib/reports/store";
import { appendMessage, classifyLatestTurn, openPromptForReply } from "./store";

let handle: DbHandle;
const made: string[] = [];

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

afterAll(async () => {
  if (made.length > 0) {
    await handle.db.delete(reports).where(inArray(reports.conversationId, made));
    await handle.db.delete(conversations).where(inArray(conversations.id, made));
  }
  await handle.close();
});

function newConversation(): string {
  const id = randomUUID();
  made.push(id);
  return id;
}

const SUGGESTIONS = { terrible: "t", not_good: "n", fine: "f", great: "g" };

type Step = { outcome: TriggerOutcome; task?: "new" | "latest"; reason?: string };

/** A classifier that answers from a script and records what it was shown. */
function scripted(steps: Step[]) {
  const seen: ClassifierInput[] = [];
  const classifier: Classifier = {
    async classifyTurn(input): Promise<ClassifierResult> {
      seen.push(input);
      const step = steps.shift();
      if (!step) throw new Error("The classifier was called more often than scripted.");
      const target = step.outcome === "none" ? "none" : (step.task ?? "new");
      return {
        outcome: step.outcome,
        taskId: target === "latest" ? (input.tasks.at(-1)?.id ?? null) : null,
        newTaskTitle: target === "new" ? "Evidence matrix" : null,
        reason: step.reason ?? `scripted ${step.outcome}`,
        suggestions: step.outcome === "none" ? null : SUGGESTIONS,
      };
    },
  };
  return { classifier, seen };
}

/** One attorney message and one Esquire reply, then classify the reply. */
async function turn(conversationId: string, classifier: Classifier, text = "…") {
  const { db } = handle;
  await appendMessage(db, { id: randomUUID(), conversationId, role: "user", content: `ask ${text}` });
  await appendMessage(db, { id: randomUUID(), conversationId, role: "assistant", content: `reply ${text}` });
  return classifyLatestTurn(db, classifier, conversationId);
}

async function promptCount(conversationId: string): Promise<number> {
  const rows = await handle.db
    .select({ id: feedbackPrompts.id })
    .from(feedbackPrompts)
    .innerJoin(tasks, eq(tasks.id, feedbackPrompts.taskId))
    .where(eq(tasks.conversationId, conversationId));
  return rows.length;
}

describe("feedback prompt timing (real Postgres, scripted classifier)", () => {
  it("prompts once after complete work and not on the follow-up", async () => {
    const conversationId = newConversation();
    const { classifier, seen } = scripted([
      { outcome: "complete_work", reason: "Five of five files covered." },
      { outcome: "none" },
      { outcome: "complete_work", task: "latest" },
    ]);

    const delivered = await turn(conversationId, classifier, "matrix");
    expect(delivered.prompt).toMatchObject({
      taskTitle: "Evidence matrix",
      about: "work",
      report: null,
    });

    expect((await turn(conversationId, classifier, "follow-up")).prompt).toBeNull();
    // Even if a later turn is judged complete work on the same task.
    expect((await turn(conversationId, classifier, "revision")).prompt).toBeNull();
    expect(await promptCount(conversationId)).toBe(1);

    // The classifier was told the task had already been prompted.
    expect(seen[2]?.tasks).toEqual([
      { id: expect.any(String), title: "Evidence matrix", prompted: true },
    ]);

    // The reason was recorded with the trigger that produced the prompt.
    const [trigger] = await handle.db
      .select()
      .from(triggers)
      .where(eq(triggers.messageId, delivered.prompt?.messageId ?? ""));
    expect(trigger).toMatchObject({
      outcome: "complete_work",
      reason: "Five of five files covered.",
      suggestions: SUGGESTIONS,
    });
  });

  it("classifies only up to the requested reply, scoped to its conversation", async () => {
    const conversationId = newConversation();
    const { db } = handle;
    const { classifier, seen } = scripted([
      { outcome: "complete_work" },
      { outcome: "complaint", task: "latest" },
    ]);
    const first = randomUUID();
    const second = randomUUID();
    await appendMessage(db, { conversationId, id: randomUUID(), role: "user", content: "ask" });
    await appendMessage(db, { conversationId, id: first, role: "assistant", content: "matrix" });
    await appendMessage(db, { conversationId, id: randomUUID(), role: "user", content: "wrong" });
    await appendMessage(db, { conversationId, id: second, role: "assistant", content: "why?" });

    expect((await classifyLatestTurn(db, classifier, newConversation(), first)).prompt).toBeNull();
    expect(seen).toHaveLength(0);
    const original = await classifyLatestTurn(db, classifier, conversationId, first);
    expect(original.prompt?.messageId).toBe(first);
    expect(seen[0]?.messages.map((m) => m.content)).toEqual(["ask", "matrix"]);
    expect((await classifyLatestTurn(db, classifier, conversationId, second)).prompt).toBeNull();
    expect(seen[1]?.tasks).toEqual([expect.objectContaining({ prompted: true })]);
    expect(await openPromptForReply(db, conversationId, second)).toEqual(original.prompt);
    expect(await openPromptForReply(db, newConversation(), second)).toBeNull();
    expect(await promptCount(conversationId)).toBe(1);
    await saveRating(db, {
      submissionKey: randomUUID(), rating: "fine", source: "prompt",
      conversationId, promptId: original.prompt!.id,
    });
    expect(await openPromptForReply(db, conversationId, second)).toBeNull();
  });

  it("holds the prompt back on incomplete work and gives it when the correction begins", async () => {
    const conversationId = newConversation();
    const { classifier } = scripted([
      { outcome: "incomplete_work" },
      { outcome: "correction_begun", task: "latest" },
      { outcome: "complete_work", task: "latest" },
      { outcome: "complaint", task: "latest" },
    ]);

    // Three of five files, silently: no prompt, and the task's one prompt is unused.
    const partial = await turn(conversationId, classifier, "partial matrix");
    expect(partial.outcome).toBe("incomplete_work");
    expect(partial.prompt).toBeNull();
    expect(await promptCount(conversationId)).toBe(0);
    const [task] = await handle.db
      .select()
      .from(tasks)
      .where(eq(tasks.conversationId, conversationId));
    expect(task?.title).toBe("Evidence matrix");

    // Esquire acknowledges the omission and starts correcting: now it asks,
    // about the original work, on the same task.
    const correcting = await turn(conversationId, classifier, "why skipped");
    expect(correcting.prompt).toMatchObject({
      taskTitle: "Evidence matrix",
      about: "original_work",
    });

    // Nothing later on that task brings a second prompt.
    expect((await turn(conversationId, classifier, "corrected")).prompt).toBeNull();
    expect((await turn(conversationId, classifier, "still wrong")).prompt).toBeNull();
    expect(await promptCount(conversationId)).toBe(1);
    expect(
      await handle.db.select().from(tasks).where(eq(tasks.conversationId, conversationId)),
    ).toHaveLength(1);
  });

  it("prompts for an explicit complaint about work that was never prompted", async () => {
    const conversationId = newConversation();
    const { classifier } = scripted([
      { outcome: "incomplete_work" },
      { outcome: "complaint", task: "latest" },
    ]);
    expect((await turn(conversationId, classifier)).prompt).toBeNull();
    expect((await turn(conversationId, classifier)).prompt).toMatchObject({ about: "work" });
  });

  it("decides each turn once, however often or concurrently it is asked", async () => {
    const conversationId = newConversation();
    const { classifier, seen } = scripted(
      Array.from({ length: 6 }, () => ({ outcome: "complete_work" as const })),
    );
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "user", content: "ask" });
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "assistant", content: "reply" });

    const results = await Promise.all(
      Array.from({ length: 6 }, () => classifyLatestTurn(handle.db, classifier, conversationId)),
    );
    expect(new Set(results.map((result) => result.prompt?.id)).size).toBe(1);
    expect(results[0]?.prompt).not.toBeNull();
    expect(await promptCount(conversationId)).toBe(1);
    // Losers of the race left no task or trigger behind.
    expect(
      await handle.db.select().from(tasks).where(eq(tasks.conversationId, conversationId)),
    ).toHaveLength(1);
    expect(
      await handle.db.select().from(triggers).where(eq(triggers.conversationId, conversationId)),
    ).toHaveLength(1);

    // Asking again later does not consult the classifier at all.
    const calls = seen.length;
    const again = await classifyLatestTurn(handle.db, classifier, conversationId);
    expect(again.prompt?.id).toBe(results[0]?.prompt?.id);
    expect(seen).toHaveLength(calls);
  });

  it("the database refuses a second prompt for a task", async () => {
    const conversationId = newConversation();
    const first = await turn(conversationId, scripted([{ outcome: "complete_work" }]).classifier);
    const [existing] = await handle.db
      .select()
      .from(feedbackPrompts)
      .where(eq(feedbackPrompts.id, first.prompt?.id ?? ""));
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "assistant", content: "x" });
    const [other] = await handle.db
      .insert(triggers)
      .values({
        conversationId,
        messageId: (
          await handle.db.query.messages.findFirst({
            where: (m, { and, eq: equals }) =>
              and(equals(m.conversationId, conversationId), equals(m.content, "x")),
          })
        )?.id as string,
        taskId: existing?.taskId,
        outcome: "complaint",
        reason: "direct insert",
      })
      .returning();
    await expect(
      handle.db
        .insert(feedbackPrompts)
        .values({ taskId: existing?.taskId as string, triggerId: other?.id as string }),
    ).rejects.toThrow();
  });

  it("does nothing when the latest message is the attorney's, or there is none", async () => {
    const conversationId = newConversation();
    const { classifier, seen } = scripted([]);
    expect(await classifyLatestTurn(handle.db, classifier, conversationId)).toEqual({
      outcome: null,
      prompt: null,
    });
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "user", content: "ask" });
    expect((await classifyLatestTurn(handle.db, classifier, conversationId)).prompt).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it("records nothing when the classifier fails, so the turn can be tried again", async () => {
    const conversationId = newConversation();
    const failing: Classifier = {
      classifyTurn: async () => {
        throw new Error("provider outage");
      },
    };
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "user", content: "ask" });
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "assistant", content: "reply" });
    await expect(classifyLatestTurn(handle.db, failing, conversationId)).rejects.toThrow("provider outage");
    expect(
      await handle.db.select().from(triggers).where(eq(triggers.conversationId, conversationId)),
    ).toHaveLength(0);

    const retried = await classifyLatestTurn(
      handle.db,
      scripted([{ outcome: "complete_work" }]).classifier,
      conversationId,
    );
    expect(retried.prompt).not.toBeNull();
  });

  it("stores a repeated message once", async () => {
    const conversationId = newConversation();
    const message = { id: randomUUID(), conversationId, role: "user" as const, content: "ask" };
    await appendMessage(handle.db, message);
    await appendMessage(handle.db, { ...message, content: "ask, resent" });
    const rows = await handle.db.query.messages.findMany({
      where: (m, { eq: equals }) => equals(m.conversationId, conversationId),
    });
    expect(rows.map((row) => row.content)).toEqual(["ask"]);
  });
});

describe("rating from a feedback prompt (real Postgres)", () => {
  it("makes one report tied to the task, whatever key a repeat carries", async () => {
    const conversationId = newConversation();
    const { prompt } = await turn(conversationId, scripted([{ outcome: "complete_work" }]).classifier);
    const promptId = prompt?.id as string;
    const input = {
      submissionKey: `dbtest-${randomUUID()}`,
      rating: "not_good" as const,
      source: "prompt" as const,
      conversationId,
      promptId,
    };

    const first = await saveRating(handle.db, input);
    expect(first.created).toBe(true);
    const [task] = await handle.db.select().from(tasks).where(eq(tasks.conversationId, conversationId));
    expect(first.report).toMatchObject({ source: "prompt", taskId: task?.id, promptId, rating: "not_good" });

    // Same key (a retry) and a different key (another tab): still that report.
    const retry = await saveRating(handle.db, input);
    const otherKey = await saveRating(handle.db, {
      ...input,
      submissionKey: `dbtest-${randomUUID()}`,
      rating: "great",
    });
    for (const result of [retry, otherKey]) {
      expect(result.created).toBe(false);
      expect(result.report.reference).toBe(first.report.reference);
      expect(result.report.rating).toBe("not_good");
    }
    expect(
      await handle.db.select().from(reports).where(eq(reports.conversationId, conversationId)),
    ).toHaveLength(1);

    // A prompt report is not what the feedback form shows after a reload.
    expect(await getLatestFormReport(handle.db, conversationId)).toBeNull();

    // Classifying that turn again now shows the saved report with the prompt.
    const again = await classifyLatestTurn(handle.db, scripted([]).classifier, conversationId);
    expect(again.prompt?.report).toEqual({ reference: first.report.reference, rating: "not_good" });
  });

  it("a form report belongs to no task and leaves the task's prompt unused", async () => {
    const conversationId = newConversation();
    const { classifier } = scripted([{ outcome: "incomplete_work" }, { outcome: "correction_begun", task: "latest" }]);
    await turn(conversationId, classifier);
    const form = await saveRating(handle.db, {
      submissionKey: `dbtest-${randomUUID()}`,
      rating: "terrible",
      source: "form",
      conversationId,
    });
    expect(form.report).toMatchObject({ source: "form", taskId: null, promptId: null });
    expect((await turn(conversationId, classifier)).prompt).not.toBeNull();
  });

  it("refuses a prompt from another conversation, an unknown prompt, and a prompt report without one", async () => {
    const conversationId = newConversation();
    const { prompt } = await turn(conversationId, scripted([{ outcome: "complete_work" }]).classifier);
    const base = { submissionKey: `dbtest-${randomUUID()}`, rating: "fine" as const, source: "prompt" as const };
    for (const input of [
      { ...base, conversationId: newConversation(), promptId: prompt?.id },
      { ...base, conversationId, promptId: randomUUID() },
      { ...base, conversationId },
      { ...base, source: "form" as const, conversationId, promptId: prompt?.id },
    ]) {
      await expect(saveRating(handle.db, input)).rejects.toBeInstanceOf(InvalidReportInputError);
    }
    expect(
      await handle.db.select().from(reports).where(eq(reports.conversationId, conversationId)),
    ).toHaveLength(0);
  });
});
