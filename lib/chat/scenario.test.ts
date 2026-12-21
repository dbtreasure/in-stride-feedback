import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { findPersona } from "@/lib/access/persona";
import { SCENARIOS } from "@/lib/scenarios/transcripts";
import { createChatHandler, type ChatRunner, type Transcript } from "./handler";

function post(body: unknown): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function* streamOf(...chunks: string[]): AsyncGenerator<string> {
  yield* chunks;
}

function setup(options: { apiKey?: string; failingStore?: boolean } = {}) {
  const saved: { who: string; conversationId: string; id?: string; content: string }[] = [];
  const transcript: Transcript = {
    saveAttorneyMessage: async (conversationId, message) => {
      if (options.failingStore) throw new Error("database down");
      saved.push({ who: "attorney", conversationId, ...message });
    },
    saveEsquireMessage: async (conversationId, content, id) => {
      if (options.failingStore) throw new Error("database down");
      saved.push({ who: "esquire", conversationId, content, id });
    },
  };
  const runAgent = vi.fn<ChatRunner>(async () => streamOf("Live ", "reply."));
  const logError = vi.fn();
  const handler = createChatHandler({
    getVisitor: () => ({ access: "granted", persona: findPersona("attorney") }),
    getProviderEnv: () => ({ OPENAI_API_KEY: options.apiKey }),
    runAgent,
    transcript,
    scenarioPauseMs: 0,
    logError,
  });
  return { handler, runAgent, saved, logError };
}

describe("chat handler: stored turns and scenarios", () => {
  it("plays a scripted turn with no key and no model, and stores both sides", async () => {
    const { handler, runAgent, saved } = setup({ apiKey: undefined });
    const conversationId = randomUUID();
    const messageId = randomUUID();
    const response = await handler(
      post({ conversationId, scenario: { id: "missed_files", step: 0, messageId } }),
    );

    const turn = SCENARIOS.missed_files.turns[0];
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(turn?.esquire);
    expect(runAgent).not.toHaveBeenCalled();
    expect(saved).toEqual([
      { who: "attorney", conversationId, id: messageId, content: turn?.attorney },
      { who: "esquire", conversationId, id: response.headers.get("X-Reply-Id"), content: turn?.esquire },
    ]);
  });

  it.each([
    ["an unknown scenario", { id: "nope", step: 0 }],
    ["a step past the end", { id: "complete_review", step: 99 }],
    ["a negative step", { id: "complete_review", step: -1 }],
  ])("rejects %s without storing anything", async (_, scenario) => {
    const { handler, saved } = setup();
    const response = await handler(
      post({
        conversationId: randomUUID(),
        scenario: { ...scenario, messageId: randomUUID() },
      }),
    );
    expect(response.status).toBe(400);
    expect(saved).toEqual([]);
  });

  it("stores the attorney's latest message and the live reply of a free turn", async () => {
    const { handler, saved } = setup({ apiKey: "test-key" });
    const conversationId = randomUUID();
    const id = randomUUID();
    const response = await handler(
      post({
        conversationId,
        messages: [
          { id: randomUUID(), role: "user", content: "Earlier question" },
          { id: randomUUID(), role: "assistant", content: "Earlier answer" },
          { id, role: "user", content: "  Latest question  " },
        ],
      }),
    );
    expect(await response.text()).toBe("Live reply.");
    expect(saved).toEqual([
      { who: "attorney", conversationId, id, content: "Latest question" },
      { who: "esquire", conversationId, id: response.headers.get("X-Reply-Id"), content: "Live reply." },
    ]);
  });

  it("stores nothing when the browser names no conversation", async () => {
    const { handler, saved } = setup({ apiKey: "test-key" });
    const response = await handler(
      post({ messages: [{ role: "user", content: "Hello" }] }),
    );
    expect(await response.text()).toBe("Live reply.");
    expect(saved).toEqual([]);
  });

  it("still answers when storing fails", async () => {
    const { handler, logError } = setup({ apiKey: "test-key", failingStore: true });
    const response = await handler(
      post({
        conversationId: randomUUID(),
        messages: [{ id: randomUUID(), role: "user", content: "Hello" }],
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("Live reply.");
    expect(logError).toHaveBeenCalledTimes(2);
  });
});
