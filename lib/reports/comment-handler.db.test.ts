// The comment route against the real local Postgres. Removes only the
// conversations and reports it made.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona } from "@/lib/access/persona";
import type { Classifier } from "@/lib/ai/classifier";
import { createPromptHandler } from "@/lib/conversations/handler";
import { appendMessage } from "@/lib/conversations/store";
import { connect, type DbHandle } from "@/lib/db/client";
import { conversations, reports } from "@/lib/db/schema";
import { createCommentHandler } from "./comment-handler";
import { createReportHandlers } from "./handler";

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

const REASON = "Private reasoning that stays with staff.";
const SUGGESTIONS = {
  terrible: "It got the facts wrong.",
  not_good: "It skipped two of the five files.",
  fine: "It was slow but right.",
  great: "The matrix covered every file.",
};
const classifier: Classifier = {
  async classifyTurn() {
    return {
      outcome: "complete_work",
      taskId: null,
      newTaskTitle: "Evidence matrix",
      reason: REASON,
      suggestions: SUGGESTIONS,
    };
  },
};

const deps = { checkAccess: () => "granted" as const, getDb: () => handle.db };

function post(path: string, body: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Esquire delivers work, prompts, and the attorney rates it "Not good". */
async function ratedFromPrompt() {
  const conversationId = randomUUID();
  made.push(conversationId);
  await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "user", content: "ask" });
  await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "assistant", content: "reply" });

  const prompts = createPromptHandler({
    getVisitor: () => ({ access: "granted", persona: findPersona("attorney") }),
    getDb: deps.getDb,
    getClassifier: async () => classifier,
  });
  const prompted = await prompts(post("/api/prompts", { conversationId }));
  const promptBody = await prompted.text();
  const { prompt } = JSON.parse(promptBody) as {
    prompt: { id: string; suggestions: typeof SUGGESTIONS };
  };

  const rated = await createReportHandlers(deps).POST(
    post("/api/reports", {
      submissionKey: randomUUID(),
      rating: "not_good",
      conversationId,
      promptId: prompt.id,
    }),
  );
  const { report } = (await rated.json()) as { report: { reference: string } };
  return { conversationId, reference: report.reference, prompt, promptBody };
}

async function stored(reference: string) {
  const [row] = await handle.db
    .select()
    .from(reports)
    .where(eq(reports.reference, reference));
  return row;
}

describe("commenting through the route (real Postgres)", () => {
  it("offers the suggested comments with the prompt and keeps the classifier's reason on the server", async () => {
    const { prompt, promptBody } = await ratedFromPrompt();
    expect(prompt.suggestions).toEqual(SUGGESTIONS);
    expect(promptBody).not.toContain(REASON);
    expect(promptBody).not.toContain("reason");
    expect(promptBody).not.toContain("outcome");
  });

  it("saves the suggestion sent unchanged, once, and refuses a different second comment", async () => {
    const POST = createCommentHandler(deps);
    const { conversationId, reference } = await ratedFromPrompt();
    const comment = {
      reference,
      conversationId,
      comment: SUGGESTIONS.not_good,
      basis: "suggestion",
    };

    const first = await POST(post("/api/reports/comment", comment));
    expect(first.status).toBe(201);
    const body = await first.text();
    expect(JSON.parse(body)).toEqual({
      report: { reference, rating: "not_good", comment: SUGGESTIONS.not_good },
    });
    // Nothing internal: no authorship, ids, task or classifier reasoning.
    expect(body).not.toContain("accepted");
    expect(body).not.toContain(REASON);
    expect(first.headers.get("Cache-Control")).toBe("no-store");

    // The same comment again is already saved.
    const repeat = await POST(post("/api/reports/comment", comment));
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual(JSON.parse(body));

    const second = await POST(
      post("/api/reports/comment", { ...comment, comment: "Something else.", basis: "own" }),
    );
    expect(second.status).toBe(409);
    const refusal = await second.text();
    expect(JSON.parse(refusal)).toMatchObject({ error: { code: "already_commented" } });
    // The refusal does not hand the saved comment back.
    expect(refusal).not.toContain(SUGGESTIONS.not_good);

    const rows = await handle.db
      .select()
      .from(reports)
      .where(eq(reports.conversationId, conversationId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reference,
      rating: "not_good",
      source: "prompt",
      comment: SUGGESTIONS.not_good,
      commentSource: "accepted",
    });
  });

  it("records an edited suggestion and the attorney's own words", async () => {
    const POST = createCommentHandler(deps);
    const edited = await ratedFromPrompt();
    await POST(
      post("/api/reports/comment", {
        reference: edited.reference,
        conversationId: edited.conversationId,
        comment: "It skipped two of the five files, both invoices.",
        basis: "suggestion",
      }),
    );
    expect((await stored(edited.reference))?.commentSource).toBe("edited");

    const written = await ratedFromPrompt();
    await POST(
      post("/api/reports/comment", {
        reference: written.reference,
        conversationId: written.conversationId,
        comment: "The table was hard to read.",
        basis: "own",
      }),
    );
    expect((await stored(written.reference))?.commentSource).toBe("written");
  });

  it("finds nothing to comment on from another conversation", async () => {
    const POST = createCommentHandler(deps);
    const { reference } = await ratedFromPrompt();
    const response = await POST(
      post("/api/reports/comment", {
        reference,
        conversationId: randomUUID(),
        comment: "Not mine to say.",
        basis: "own",
      }),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
    expect((await stored(reference))?.comment).toBeNull();
  });

  it("asks for the report's reassessment to be started once, when the comment is first saved", async () => {
    const saved: { id: string; evidenceVersion: number }[] = [];
    const POST = createCommentHandler({
      ...deps,
      onCommentSaved: (report) => saved.push({ id: report.id, evidenceVersion: report.evidenceVersion }),
    });
    const { conversationId, reference } = await ratedFromPrompt();
    const comment = { reference, conversationId, comment: "It missed two files.", basis: "own" };

    expect((await POST(post("/api/reports/comment", comment))).status).toBe(201);
    // A repeat, a refused second comment and a stranger's attempt start nothing.
    expect((await POST(post("/api/reports/comment", comment))).status).toBe(200);
    expect((await POST(post("/api/reports/comment", { ...comment, comment: "Other." }))).status).toBe(409);
    expect(
      (await POST(post("/api/reports/comment", { ...comment, conversationId: randomUUID() }))).status,
    ).toBe(404);

    const report = await stored(reference);
    expect(saved).toEqual([{ id: report?.id, evidenceVersion: 2 }]);
  });
});
