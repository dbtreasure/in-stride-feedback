// LIVE CHECK. Calls the real classifier (OpenAI) on the two scripted
// scenarios and reports what it actually decided. Opt-in: it runs only with
// LIVE_CHECKS=1, through `npm run test:live`.
//
// It writes to the local database under conversations it creates, and removes
// exactly those afterwards. Nothing is created at the provider.
import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { setTracingDisabled } from "@openai/agents";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openAiClassifier } from "@/lib/ai/openai-classifier";
import { connect, type DbHandle } from "@/lib/db/client";
import { conversations, messages, tasks, triggers } from "@/lib/db/schema";
import { SCENARIOS, type ScenarioId } from "@/lib/scenarios/transcripts";
import { appendMessage, classifyLatestTurn } from "./store";

const enabled = process.env.LIVE_CHECKS === "1";
setTracingDisabled(true);

let handle: DbHandle;
const made: string[] = [];

beforeAll(() => {
  if (enabled) handle = connect(process.env.DATABASE_URL);
});

afterAll(async () => {
  if (!enabled) return;
  if (made.length > 0) {
    await handle.db.delete(conversations).where(inArray(conversations.id, made));
  }
  await handle.close();
});

/** Plays a scenario through storage and the real classifier, turn by turn. */
async function play(id: ScenarioId, turns = SCENARIOS[id].turns) {
  const conversationId = randomUUID();
  made.push(conversationId);
  const prompted: boolean[] = [];
  for (const turn of turns) {
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "user", content: turn.attorney });
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "assistant", content: turn.esquire });
    const { prompt } = await classifyLatestTurn(handle.db, openAiClassifier, conversationId);
    prompted.push(prompt !== null);
  }
  const recorded = await handle.db
    .select({ outcome: triggers.outcome, reason: triggers.reason, taskId: triggers.taskId, suggestions: triggers.suggestions })
    .from(triggers)
    .innerJoin(messages, eq(messages.id, triggers.messageId))
    .where(eq(triggers.conversationId, conversationId))
    .orderBy(asc(messages.position));
  const taskRows = await handle.db.select().from(tasks).where(eq(tasks.conversationId, conversationId));
  // The observed result is the point of a live check: print it.
  console.log(
    `\n[live] ${id}\n` +
      recorded
        .map((row, index) => `  turn ${index + 1}: ${row.outcome}${prompted[index] ? "  -> PROMPT" : ""}\n    reason: ${row.reason}`)
        .join("\n") +
      `\n  tasks: ${taskRows.map((task) => JSON.stringify(task.title)).join(", ")}` +
      `\n  suggestions (first prompting turn): ${JSON.stringify(recorded.find((row) => row.suggestions)?.suggestions)}`,
  );
  return { prompted, outcomes: recorded.map((row) => row.outcome), taskCount: taskRows.length };
}

describe.skipIf(!enabled)("LIVE: real classifier on the scripted scenarios", () => {
  it("complete five-file review: one prompt, after the result", async () => {
    const result = await play("complete_review");
    expect(result.prompted).toEqual([true, false]);
    expect(result.outcomes[0]).toBe("complete_work");
  });

  it("missed files: no prompt until the correction begins, and never a second", async () => {
    const result = await play("missed_files");
    expect(result.prompted).toEqual([false, true, false]);
    expect(result.outcomes.slice(0, 2)).toEqual(["incomplete_work", "correction_begun"]);
    expect(result.taskCount).toBe(1);
  });

  it.each(["complete_review", "missed_files"] as const)("ties a direct complaint after %s to the original task", async (id) => {
    const result = await play(id, [
      SCENARIOS[id].turns[0]!,
      { attorney: "this is totally wrong", esquire: "Which part of the matrix do you disagree with?" },
    ]);
    expect(result.outcomes[1]).toBe("complaint");
    expect(result.prompted).toEqual(id === "complete_review" ? [true, false] : [false, true]);
    expect(result.taskCount).toBe(1);
  });
});
