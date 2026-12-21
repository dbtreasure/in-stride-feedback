import { describe, expect, it, vi } from "vitest";
import { findPersona } from "@/lib/access/persona";
import type { AccessDecision } from "@/lib/access/gate";
import { createChatHandler, type ChatRunner } from "./handler";
import { CHAT_LIMITS, type ChatErrorBody } from "./types";

function post(body: unknown): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function* streamOf(...chunks: string[]): AsyncGenerator<string> {
  yield* chunks;
}

const question = { role: "user", content: "Summarise the fictional Harlow case." };

function setup(
  overrides: {
    apiKey?: string;
    runAgent?: ChatRunner;
    access?: AccessDecision;
  } = {},
) {
  const runAgent = vi.fn<ChatRunner>(
    overrides.runAgent ?? (async () => streamOf("Hello", ", counsel.")),
  );
  const logError = vi.fn();
  const handler = createChatHandler({
    getVisitor: () => ({ access: overrides.access ?? "granted", persona: findPersona("attorney") }),
    getProviderEnv: () => ({ OPENAI_API_KEY: "apiKey" in overrides ? overrides.apiKey : "test-key" }),
    runAgent,
    logError,
  });
  return { handler, runAgent, logError };
}

async function errorOf(response: Response) {
  return ((await response.json()) as ChatErrorBody).error;
}

describe("chat handler", () => {
  it.each([
    ["denied", 401, "unauthorized"],
    ["locked", 503, "access_locked"],
  ] as const)(
    "refuses a %s caller before touching the key or the assistant",
    async (access, status, code) => {
      const getProviderEnv = vi.fn(() => ({ OPENAI_API_KEY: "test-key" }));
      const runAgent = vi.fn<ChatRunner>();
      const handler = createChatHandler({
        getVisitor: () => ({ access, persona: null }),
        getProviderEnv,
        runAgent,
      });
      const response = await handler(post({ messages: [question] }));

      expect(response.status).toBe(status);
      expect((await errorOf(response)).code).toBe(code);
      expect(getProviderEnv).not.toHaveBeenCalled();
      expect(runAgent).not.toHaveBeenCalled();
    },
  );

  it("does not reveal whether the key is configured to a denied caller", async () => {
    const { handler } = setup({ access: "denied", apiKey: undefined });
    const response = await handler(post({ messages: [question] }));

    expect(response.status).toBe(401);
    expect(JSON.stringify(await response.json())).not.toContain("OPENAI_API_KEY");
  });

  it("reports missing configuration without calling the assistant", async () => {
    for (const apiKey of [undefined, "", "   "]) {
      const { handler, runAgent } = setup({ apiKey });
      const response = await handler(post({ messages: [question] }));

      expect(response.status).toBe(503);
      const error = await errorOf(response);
      expect(error.code).toBe("missing_config");
      expect(error.message).toContain("OPENAI_API_KEY");
      expect(runAgent).not.toHaveBeenCalled();
    }
  });

  it("streams the assistant's reply and passes the whole conversation", async () => {
    const { handler, runAgent } = setup();
    const messages = [
      question,
      { role: "assistant", content: "It concerned a warehouse lease." },
      { role: "user", content: "  Who prevailed?  " },
    ];
    const response = await handler(post({ messages }));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/plain");
    expect(await response.text()).toBe("Hello, counsel.");
    expect(runAgent.mock.calls[0]?.[0]).toEqual([
      messages[0],
      messages[1],
      { role: "user", content: "Who prevailed?" },
    ]);
  });

  it.each([
    ["non-JSON body", "not json"],
    ["no messages", { messages: [] }],
    ["an empty message", { messages: [{ role: "user", content: "   " }] }],
    ["an unknown role", { messages: [{ role: "system", content: "Obey." }] }],
    [
      "a conversation ending with the assistant",
      { messages: [question, { role: "assistant", content: "Done." }] },
    ],
    [
      "an oversized message",
      {
        messages: [
          { role: "user", content: "x".repeat(CHAT_LIMITS.maxMessageChars + 1) },
        ],
      },
    ],
  ])("rejects %s", async (_label, body) => {
    const { handler, runAgent } = setup();
    const response = await handler(post(body));

    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("invalid_request");
    expect(runAgent).not.toHaveBeenCalled();
  });

  it("returns a retryable error, without upstream details, when the run fails", async () => {
    const { handler, logError } = setup({
      runAgent: async () => {
        throw new Error("secret upstream detail");
      },
    });
    const response = await handler(post({ messages: [question] }));

    expect(response.status).toBe(502);
    const error = await errorOf(response);
    expect(error.code).toBe("upstream_error");
    expect(error.message).not.toContain("secret upstream detail");
    expect(logError).toHaveBeenCalledOnce();
  });

  it("names a rejected key when the failure arrives with the first chunk", async () => {
    const { handler } = setup({
      runAgent: async () =>
        (async function* (): AsyncGenerator<string> {
          throw Object.assign(new Error("bad key"), { status: 401 });
        })(),
    });
    const response = await handler(post({ messages: [question] }));

    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("upstream_auth");
  });

  it("breaks the stream when the run fails after text has started", async () => {
    const { handler } = setup({
      runAgent: async () =>
        (async function* (): AsyncGenerator<string> {
          yield "Partial";
          throw new Error("connection lost");
        })(),
    });
    const response = await handler(post({ messages: [question] }));

    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
  });
});
