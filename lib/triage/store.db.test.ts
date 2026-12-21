// The triage card's read and its route, against the real local Postgres with
// the demo data seeded. Removes only the conversations and reports it made.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona, type Persona } from "@/lib/access/persona";
import type { Classifier } from "@/lib/ai/classifier";
import { appendMessage, classifyLatestTurn } from "@/lib/conversations/store";
import { connect, type DbHandle } from "@/lib/db/client";
import { conversations, reports, type TriggerOutcome } from "@/lib/db/schema";
import { addComment, saveRating } from "@/lib/reports/store";
import type { TriageCardView } from "./card-view";
import { createTriageCardHandlers } from "./handler";
import { EXCERPT_MESSAGE_LIMIT, getTriageCard } from "./store";

let handle: DbHandle;
const made: string[] = [];
const attorney = findPersona("attorney") as Persona;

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

const SUGGESTIONS = {
  terrible: "It was unusable.",
  not_good: "Two files were skipped without a word.",
  fine: "It was fine.",
  great: "It was great.",
};

/** A classifier that gives one scripted answer about the latest task. */
function answering(outcome: TriggerOutcome, reason: string, task: "new" | "latest"): Classifier {
  return {
    async classifyTurn(input) {
      return {
        outcome,
        taskId: task === "latest" ? (input.tasks.at(-1)?.id ?? null) : null,
        newTaskTitle: task === "new" ? "Evidence matrix" : null,
        reason,
        suggestions: outcome === "none" ? null : SUGGESTIONS,
      };
    },
  };
}

/** One exchange: the attorney writes, Esquire answers, the turn is classified. */
async function exchange(
  conversationId: string,
  attorneySays: string,
  esquireSays: string,
  classifier: Classifier,
) {
  const ids = { attorney: randomUUID(), esquire: randomUUID() };
  await appendMessage(handle.db, {
    id: ids.attorney,
    conversationId,
    role: "user",
    content: attorneySays,
  });
  await appendMessage(handle.db, {
    id: ids.esquire,
    conversationId,
    role: "assistant",
    content: esquireSays,
  });
  const turn = await classifyLatestTurn(handle.db, classifier, conversationId);
  return { ids, turn };
}

/**
 * The missed-files conversation up to the feedback prompt, then one more
 * exchange after it. Returns the prompt and the message ids in order.
 */
async function missedFilesConversation() {
  const conversationId = newConversation();
  const first = await exchange(
    conversationId,
    "Build an evidence matrix from the five files.",
    "Evidence matrix from three files.",
    answering("incomplete_work", "The matrix cites three of five files.", "new"),
  );
  const second = await exchange(
    conversationId,
    "Why were two files skipped?",
    "You're right. I'm correcting that now.",
    answering(
      "correction_begun",
      "Esquire acknowledged skipping two files and began correcting the matrix.",
      "latest",
    ),
  );
  const third = await exchange(
    conversationId,
    "Go ahead and finish.",
    "Corrected matrix from all five files.",
    answering("complete_work", "The corrected matrix covers all five files.", "latest"),
  );
  const prompt = second.turn.prompt;
  if (!prompt) throw new Error("The correction should have earned a feedback prompt.");
  return { conversationId, prompt, first, second, third };
}

async function rateFromPrompt(conversationId: string, promptId: string) {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "prompt",
    conversationId,
    promptId,
    attorneyId: attorney.attorneyId ?? undefined,
  });
  return report;
}

describe("triage card (real Postgres, seeded demo data)", () => {
  it("leads with the customer, firm, rating, comment and who supplied the wording, then the excerpt and the recorded reason", async () => {
    const { conversationId, prompt, first, second } = await missedFilesConversation();
    const report = await rateFromPrompt(conversationId, prompt.id);
    await addComment(handle.db, {
      reference: report.reference,
      conversationId,
      comment: "Two files were skipped without a word. It cost me an afternoon.",
      basis: "suggestion",
    });

    const card = await getTriageCard(handle.db, report.reference);

    expect(card).toEqual<TriageCardView>({
      reference: report.reference,
      rating: "not_good",
      createdAt: report.createdAt.toISOString(),
      customerName: "Maya Chen",
      firmName: "Northline Legal",
      comment: "Two files were skipped without a word. It cost me an afternoon.",
      commentAuthorship: "edited",
      // The conversation up to the message that earned the prompt; what was
      // said afterwards is not part of why Esquire asked.
      excerpt: [
        {
          id: first.ids.attorney,
          role: "user",
          content: "Build an evidence matrix from the five files.",
          earnedPrompt: false,
        },
        {
          id: first.ids.esquire,
          role: "assistant",
          content: "Evidence matrix from three files.",
          earnedPrompt: false,
        },
        {
          id: second.ids.attorney,
          role: "user",
          content: "Why were two files skipped?",
          earnedPrompt: false,
        },
        {
          id: second.ids.esquire,
          role: "assistant",
          content: "You're right. I'm correcting that now.",
          earnedPrompt: true,
        },
      ],
      trigger: {
        outcome: "correction_begun",
        reason: "Esquire acknowledged skipping two files and began correcting the matrix.",
      },
      internal: { comments: [], upvotes: { tally: 0, voters: [] }, escalation: null },
      source: "prompt",
      unknownSender: false,
      emailFrom: null,
      emailSubject: null,
      followUpOf: null,
      followUps: [],
    });
  });

  it("shows a rating with no comment as exactly that", async () => {
    const { conversationId, prompt } = await missedFilesConversation();
    const report = await rateFromPrompt(conversationId, prompt.id);

    const card = await getTriageCard(handle.db, report.reference);

    expect(card).toMatchObject({
      reference: report.reference,
      rating: "not_good",
      comment: null,
      commentAuthorship: null,
      trigger: { outcome: "correction_begun" },
    });
    expect(card?.excerpt).toHaveLength(4);
  });

  it("keeps the excerpt to the messages nearest the one that earned the prompt", async () => {
    const conversationId = newConversation();
    const none = answering("none", "Nothing was delivered.", "new");
    for (let i = 1; i <= 4; i += 1) {
      await exchange(conversationId, `Question ${i}`, `Answer ${i}`, none);
    }
    const last = await exchange(
      conversationId,
      "Question 5",
      "Answer 5, with the memo attached.",
      answering("complete_work", "Esquire delivered the memo.", "new"),
    );
    const report = await rateFromPrompt(conversationId, last.turn.prompt?.id ?? "");

    const card = await getTriageCard(handle.db, report.reference);

    expect(EXCERPT_MESSAGE_LIMIT).toBe(6);
    expect(card?.excerpt.map((message) => message.content)).toEqual([
      "Question 3",
      "Answer 3",
      "Question 4",
      "Answer 4",
      "Question 5",
      "Answer 5, with the memo attached.",
    ]);
    expect(card?.excerpt.filter((message) => message.earnedPrompt)).toEqual([
      expect.objectContaining({ id: last.ids.esquire }),
    ]);
  });

  it("says nobody asked for a feedback-form report, and shows what had been said by then", async () => {
    const conversationId = newConversation();
    const none = answering("none", "Nothing was delivered.", "new");
    await exchange(conversationId, "What is the filing deadline?", "It is 4 March.", none);
    const { report } = await saveRating(handle.db, {
      submissionKey: randomUUID(),
      rating: "great",
      source: "form",
      conversationId,
      attorneyId: attorney.attorneyId ?? undefined,
    });
    await exchange(conversationId, "And the reply deadline?", "It is 18 March.", none);

    const card = await getTriageCard(handle.db, report.reference);

    expect(card?.trigger).toBeNull();
    expect(card?.excerpt.map(({ content, earnedPrompt }) => ({ content, earnedPrompt }))).toEqual([
      { content: "What is the filing deadline?", earnedPrompt: false },
      { content: "It is 4 March.", earnedPrompt: false },
    ]);
  });

  it("names nobody for a report attributed to no attorney, and has no excerpt without a stored conversation", async () => {
    const { report } = await saveRating(handle.db, {
      submissionKey: randomUUID(),
      rating: "fine",
      source: "form",
      conversationId: newConversation(),
    });

    const card = await getTriageCard(handle.db, report.reference);

    expect(card).toMatchObject({ customerName: null, firmName: null, excerpt: [], trigger: null });
  });

  it("finds no card for a reference that is unknown or malformed", async () => {
    expect(await getTriageCard(handle.db, "ESQ-00000000")).toBeNull();
    expect(await getTriageCard(handle.db, "not-a-reference")).toBeNull();
  });
});

describe("triage card route (real Postgres, seeded demo data)", () => {
  function cardAs(personaId: "attorney" | "triager" | "product_owner", reference: string) {
    const { GET } = createTriageCardHandlers({
      getVisitor: () => ({ access: "granted", persona: findPersona(personaId) }),
      getDb: () => handle.db,
    });
    return GET(new Request(`http://localhost/api/inbox/reports/${reference}`), {
      params: Promise.resolve({ reference }),
    });
  }

  it.each(["triager", "product_owner"] as const)("gives the %s the card", async (personaId) => {
    const { conversationId, prompt } = await missedFilesConversation();
    const report = await rateFromPrompt(conversationId, prompt.id);

    const response = await cardAs(personaId, report.reference);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { card } = (await response.json()) as { card: TriageCardView };
    expect(card).toMatchObject({
      reference: report.reference,
      customerName: "Maya Chen",
      firmName: "Northline Legal",
      trigger: {
        reason: "Esquire acknowledged skipping two files and began correcting the matrix.",
      },
    });
  });

  it("refuses the attorney her own report's card", async () => {
    const { conversationId, prompt } = await missedFilesConversation();
    const report = await rateFromPrompt(conversationId, prompt.id);

    const response = await cardAs("attorney", report.reference);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { code: "forbidden", message: "The persona you are acting as may not do this." },
    });
  });

  it("answers 404 for a report that does not exist", async () => {
    const response = await cardAs("triager", "ESQ-00000000");
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
});
