// Internal comments, internal upvotes and escalation, against the real local
// Postgres with the demo data seeded. Removes only the conversations and
// reports it made; their internal material goes with them.
import { randomUUID } from "node:crypto";
import { count, countDistinct, eq, inArray, sum } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona, type Persona, type PersonaId } from "@/lib/access/persona";
import type { Classifier } from "@/lib/ai/classifier";
import { createPromptHandler } from "@/lib/conversations/handler";
import { appendMessage } from "@/lib/conversations/store";
import { connect, type DbHandle } from "@/lib/db/client";
import { conversations, firms, reports } from "@/lib/db/schema";
import { createInboxHandlers } from "@/lib/inbox/handler";
import { createCommentHandler } from "@/lib/reports/comment-handler";
import { createReportHandlers } from "@/lib/reports/handler";
import { addComment, listReports, saveRating } from "@/lib/reports/store";
import type { InternalView, TriageCardView } from "./card-view";
import { createTriageCardHandlers } from "./handler";
import {
  addInternalComment,
  addInternalUpvote,
  escalate,
  internalUpvoteTallies,
  internalUpvoteTally,
  removeInternalUpvote,
} from "./internal";
import { createInternalHandlers } from "./internal-handler";
import { getTriageCard } from "./store";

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

const ATTORNEY_COMMENT = "It skipped two of the five files.";
const TRIAGER_NOTE = "Zebra-note: same root cause as the ingestion timeout.";
const OWNER_REPLY = "Quokka-reply: agreed, I will look this week.";
const ESCALATION_REASON = "Walrus-reason: the firm's trial ends on Friday.";
const INTERNAL_WORDS = [TRIAGER_NOTE, OWNER_REPLY, ESCALATION_REASON, "Zebra", "Quokka", "Walrus"];

/** A report from Maya Chen with her own comment on it. */
async function commentedReport() {
  const conversationId = randomUUID();
  made.push(conversationId);
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId,
    attorneyId: attorney.attorneyId ?? undefined,
  });
  await addComment(handle.db, {
    reference: report.reference,
    conversationId,
    comment: ATTORNEY_COMMENT,
    basis: "own",
  });
  return { conversationId, reference: report.reference };
}

async function internalOf(reference: string): Promise<InternalView> {
  const card = await getTriageCard(handle.db, reference);
  if (!card) throw new Error("The report should have a triage card.");
  return card.internal;
}

/** What the Inbox and any demand figure are built from. */
async function customerDemand() {
  const [totals] = await handle.db
    .select({
      reports: count(reports.id),
      firms: countDistinct(reports.firmId),
    })
    .from(reports);
  const [revenue] = await handle.db
    .select({ cents: sum(firms.monthlyRecurringRevenueCents) })
    .from(firms)
    .where(
      inArray(
        firms.id,
        handle.db.selectDistinct({ id: reports.firmId }).from(reports),
      ),
    );
  return { totals, revenue, inbox: await listReports(handle.db) };
}

describe("internal comments (real Postgres, seeded demo data)", () => {
  it("starts a card with no internal material", async () => {
    const { reference } = await commentedReport();
    expect(await internalOf(reference)).toEqual<InternalView>({
      comments: [],
      upvotes: { tally: 0, voters: [] },
      escalation: null,
    });
  });

  it("keeps one thread per card: the triager comments, the product owner replies, oldest first", async () => {
    const { reference } = await commentedReport();

    await addInternalComment(handle.db, { reference, personaId: "triager", body: TRIAGER_NOTE });
    const result = await addInternalComment(handle.db, {
      reference,
      personaId: "product_owner",
      body: OWNER_REPLY,
    });

    const { comments } = await internalOf(reference);
    expect(result).toEqual({ status: "ok", internal: await internalOf(reference) });
    expect(
      comments.map(({ authorName, authorRole, body }) => ({ authorName, authorRole, body })),
    ).toEqual([
      { authorName: "Tomas Reyes", authorRole: "triager", body: TRIAGER_NOTE },
      { authorName: "Ingrid Solberg", authorRole: "product_owner", body: OWNER_REPLY },
    ]);
    expect(Number.isNaN(Date.parse(comments[0]?.createdAt ?? ""))).toBe(false);
  });

  it("stores internal comments apart from the attorney's words, which stay as she sent them", async () => {
    const { reference } = await commentedReport();
    await addInternalComment(handle.db, { reference, personaId: "triager", body: TRIAGER_NOTE });

    const card = await getTriageCard(handle.db, reference);
    expect(card).toMatchObject({ comment: ATTORNEY_COMMENT, commentAuthorship: "written" });
    const [row] = await handle.db.select().from(reports).where(eq(reports.reference, reference));
    expect(JSON.stringify(row)).not.toContain("Zebra");
  });

  it("keeps each card's thread to itself", async () => {
    const first = await commentedReport();
    const second = await commentedReport();
    await addInternalComment(handle.db, {
      reference: first.reference,
      personaId: "triager",
      body: TRIAGER_NOTE,
    });
    expect((await internalOf(second.reference)).comments).toEqual([]);
  });

  it("finds no card to comment on, upvote or escalate for an unknown reference", async () => {
    const reference = "ESQ-00000000";
    expect(
      await addInternalComment(handle.db, { reference, personaId: "triager", body: "x" }),
    ).toEqual({ status: "not_found" });
    expect(await addInternalUpvote(handle.db, { reference, personaId: "triager" })).toEqual({
      status: "not_found",
    });
    expect(await removeInternalUpvote(handle.db, { reference, personaId: "triager" })).toEqual({
      status: "not_found",
    });
    expect(
      await escalate(handle.db, { reference, personaId: "triager", reason: "x" }),
    ).toEqual({ status: "not_found" });
  });
});

describe("internal upvotes (real Postgres, seeded demo data)", () => {
  it("counts one upvote per staff persona per card, however often it is added", async () => {
    const { reference } = await commentedReport();

    await addInternalUpvote(handle.db, { reference, personaId: "triager" });
    await addInternalUpvote(handle.db, { reference, personaId: "triager" });
    expect((await internalOf(reference)).upvotes).toEqual({
      tally: 1,
      voters: [{ personaId: "triager", name: "Tomas Reyes" }],
    });

    await addInternalUpvote(handle.db, { reference, personaId: "product_owner" });
    expect((await internalOf(reference)).upvotes).toEqual({
      tally: 2,
      voters: [
        { personaId: "triager", name: "Tomas Reyes" },
        { personaId: "product_owner", name: "Ingrid Solberg" },
      ],
    });
  });

  it("lets a persona take its own upvote back, and nobody else's", async () => {
    const { reference } = await commentedReport();
    await addInternalUpvote(handle.db, { reference, personaId: "triager" });
    await addInternalUpvote(handle.db, { reference, personaId: "product_owner" });

    const removed = await removeInternalUpvote(handle.db, { reference, personaId: "triager" });
    expect(removed).toMatchObject({
      status: "ok",
      internal: { upvotes: { tally: 1, voters: [{ personaId: "product_owner" }] } },
    });
    // Removing what is not there changes nothing.
    await removeInternalUpvote(handle.db, { reference, personaId: "triager" });
    expect((await internalOf(reference)).upvotes.tally).toBe(1);
  });

  it("reads the tally by report, for the board", async () => {
    const upvoted = await commentedReport();
    const untouched = await commentedReport();
    await addInternalUpvote(handle.db, { reference: upvoted.reference, personaId: "triager" });
    await addInternalUpvote(handle.db, {
      reference: upvoted.reference,
      personaId: "product_owner",
    });

    expect(await internalUpvoteTally(handle.db, upvoted.reference)).toBe(2);
    expect(await internalUpvoteTally(handle.db, untouched.reference)).toBe(0);
    expect(await internalUpvoteTally(handle.db, "ESQ-00000000")).toBe(0);
    expect(
      await internalUpvoteTallies(handle.db, [upvoted.reference, untouched.reference]),
    ).toEqual(
      new Map([
        [upvoted.reference, 2],
        [untouched.reference, 0],
      ]),
    );
    expect(await internalUpvoteTallies(handle.db, [])).toEqual(new Map());
  });

  it("changes no report count, firm count, revenue or Inbox ordering", async () => {
    // Three reports, the oldest of which is about to gather every upvote.
    const oldest = await commentedReport();
    await commentedReport();
    await commentedReport();
    const before = await customerDemand();

    await addInternalUpvote(handle.db, { reference: oldest.reference, personaId: "triager" });
    await addInternalUpvote(handle.db, {
      reference: oldest.reference,
      personaId: "product_owner",
    });
    await addInternalComment(handle.db, {
      reference: oldest.reference,
      personaId: "triager",
      body: TRIAGER_NOTE,
    });
    await escalate(handle.db, {
      reference: oldest.reference,
      personaId: "triager",
      reason: ESCALATION_REASON,
    });

    const after = await customerDemand();
    expect(after).toEqual(before);
    expect(after.inbox.map((report) => report.reference)).toEqual(
      before.inbox.map((report) => report.reference),
    );
    expect(await internalUpvoteTally(handle.db, oldest.reference)).toBe(2);
  });
});

describe("escalation (real Postgres, seeded demo data)", () => {
  it("records who asked and why, and nothing about priority", async () => {
    const { reference } = await commentedReport();

    const result = await escalate(handle.db, {
      reference,
      personaId: "triager",
      reason: ESCALATION_REASON,
    });

    expect(result.status).toBe("ok");
    const { escalation } = await internalOf(reference);
    expect(escalation).toEqual({
      requestedBy: "Tomas Reyes",
      reason: ESCALATION_REASON,
      createdAt: expect.any(String),
    });
  });

  it("escalates a card once: a second request leaves the first as it was", async () => {
    const { reference } = await commentedReport();
    await escalate(handle.db, { reference, personaId: "triager", reason: ESCALATION_REASON });

    const again = await escalate(handle.db, {
      reference,
      personaId: "triager",
      reason: "A different reason.",
    });

    expect(again.status).toBe("already_escalated");
    expect((await internalOf(reference)).escalation?.reason).toBe(ESCALATION_REASON);
  });
});

describe("internal material routes (real Postgres, seeded demo data)", () => {
  function as(personaId: PersonaId) {
    return createInternalHandlers({
      getVisitor: () => ({ access: "granted", persona: findPersona(personaId) }),
      getDb: () => handle.db,
    });
  }
  function call(reference: string, method: string, body?: unknown): [Request, { params: Promise<{ reference: string }> }] {
    return [
      new Request(`http://localhost/api/inbox/reports/${reference}/internal`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { params: Promise.resolve({ reference }) },
    ];
  }

  it("lets the triager comment, upvote and escalate, and the product owner reply and upvote", async () => {
    const { reference } = await commentedReport();

    const commented = await as("triager").comment(...call(reference, "POST", { body: `  ${TRIAGER_NOTE}  ` }));
    expect(commented.status).toBe(201);
    expect(commented.headers.get("Cache-Control")).toBe("no-store");
    const replied = await as("product_owner").comment(...call(reference, "POST", { body: OWNER_REPLY }));
    expect(replied.status).toBe(201);
    expect((await as("triager").upvote(...call(reference, "PUT"))).status).toBe(200);
    expect((await as("product_owner").upvote(...call(reference, "PUT"))).status).toBe(200);
    const removed = await as("product_owner").removeUpvote(...call(reference, "DELETE"));
    expect(removed.status).toBe(200);
    const escalated = await as("triager").escalate(
      ...call(reference, "POST", { reason: ESCALATION_REASON }),
    );
    expect(escalated.status).toBe(201);

    const { internal } = (await escalated.json()) as { internal: InternalView };
    expect(internal).toEqual(await internalOf(reference));
    expect(internal).toMatchObject({
      comments: [{ body: TRIAGER_NOTE }, { body: OWNER_REPLY }],
      upvotes: { tally: 1, voters: [{ personaId: "triager" }] },
      escalation: { requestedBy: "Tomas Reyes", reason: ESCALATION_REASON },
    });

    const repeat = await as("triager").escalate(...call(reference, "POST", { reason: "Again." }));
    expect(repeat.status).toBe(409);
    expect(((await repeat.json()) as { error: { code: string } }).error.code).toBe(
      "already_escalated",
    );
  });

  it("lets the product owner confirm an escalation too", async () => {
    const { reference } = await commentedReport();
    const response = await as("product_owner").escalate(
      ...call(reference, "POST", { reason: ESCALATION_REASON }),
    );
    expect(response.status).toBe(201);
    expect((await internalOf(reference)).escalation).toMatchObject({ requestedBy: "Ingrid Solberg", reason: ESCALATION_REASON });
  });

  it.each<[string, "comment" | "escalate", unknown]>([
    ["an empty internal comment", "comment", { body: "   " }],
    ["an internal comment that is too long", "comment", { body: "x".repeat(4001) }],
    ["an internal comment that is not text", "comment", { body: 7 }],
    ["an escalation with no reason", "escalate", { reason: "" }],
    ["an escalation whose reason is too long", "escalate", { reason: "x".repeat(2001) }],
    ["a body that is not JSON", "comment", undefined],
  ])("refuses %s and saves nothing", async (_, action, body) => {
    const { reference } = await commentedReport();
    const response = await as("triager")[action](...call(reference, "POST", body));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_request",
    );
    expect(await internalOf(reference)).toMatchObject({ comments: [], escalation: null });
  });

  it("answers 404 for a report that does not exist", async () => {
    const triager = as("triager");
    const reference = "ESQ-00000000";
    for (const response of [
      await triager.comment(...call(reference, "POST", { body: "x" })),
      await triager.upvote(...call(reference, "PUT")),
      await triager.removeUpvote(...call(reference, "DELETE")),
      await triager.escalate(...call(reference, "POST", { reason: "x" })),
    ]) {
      expect(response.status).toBe(404);
    }
  });

  it("shows staff the internal material on the triage card's data route", async () => {
    const { reference } = await commentedReport();
    await addInternalComment(handle.db, { reference, personaId: "triager", body: TRIAGER_NOTE });
    const { GET } = createTriageCardHandlers({
      getVisitor: () => ({ access: "granted", persona: findPersona("product_owner") }),
      getDb: () => handle.db,
    });
    const response = await GET(new Request(`http://localhost/api/inbox/reports/${reference}`), {
      params: Promise.resolve({ reference }),
    });
    const { card } = (await response.json()) as { card: TriageCardView };
    expect(card.internal.comments).toMatchObject([{ body: TRIAGER_NOTE, authorName: "Tomas Reyes" }]);
  });
});

describe("the attorney and internal material (real Postgres, seeded demo data)", () => {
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
        reason: "Esquire delivered the matrix.",
        suggestions: SUGGESTIONS,
      };
    },
  };
  const attorneyDeps = {
    checkAccess: () => "granted" as const,
    getPersona: () => attorney,
    getDb: () => handle.db,
  };
  const post = (path: string, body: unknown) =>
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  function expectNothingInternal(body: string) {
    for (const word of INTERNAL_WORDS) expect(body).not.toContain(word);
    expect(body).not.toMatch(/internal|upvote|tally|voter|escalat|Tomas Reyes|Ingrid Solberg/i);
  }

  it("gets none of it from the routes she may use", async () => {
    // Esquire prompts, she rates; staff then discuss, upvote and escalate.
    const conversationId = randomUUID();
    made.push(conversationId);
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "user", content: "ask" });
    await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "assistant", content: "reply" });
    const prompts = createPromptHandler({
      getVisitor: () => ({ access: "granted", persona: attorney }),
      getDb: attorneyDeps.getDb,
      getClassifier: async () => classifier,
    });
    const prompted = await prompts(post("/api/prompts", { conversationId }));
    const { prompt } = (await prompted.clone().json()) as { prompt: { id: string } };
    const reportRoutes = createReportHandlers(attorneyDeps);
    const rating = { submissionKey: randomUUID(), rating: "not_good", conversationId, promptId: prompt.id };
    const rated = await reportRoutes.POST(post("/api/reports", rating));
    const { report } = (await rated.json()) as { report: { reference: string } };
    const reference = report.reference;
    const form = { submissionKey: randomUUID(), rating: "fine", conversationId };
    const formRated = await reportRoutes.POST(post("/api/reports", form));
    const formReference = ((await formRated.json()) as { report: { reference: string } }).report.reference;

    for (const target of [reference, formReference]) {
      await addInternalComment(handle.db, { reference: target, personaId: "triager", body: TRIAGER_NOTE });
      await addInternalComment(handle.db, { reference: target, personaId: "product_owner", body: OWNER_REPLY });
      await addInternalUpvote(handle.db, { reference: target, personaId: "triager" });
      await escalate(handle.db, { reference: target, personaId: "triager", reason: ESCALATION_REASON });
    }

    const responses = [
      // The same rating retried, the prompt asked for again, her saved form
      // report read back, and her comment sent.
      await reportRoutes.POST(post("/api/reports", rating)),
      await prompts(post("/api/prompts", { conversationId })),
      await reportRoutes.GET(new Request(`http://localhost/api/reports?conversationId=${conversationId}`)),
      await createCommentHandler(attorneyDeps)(
        post("/api/reports/comment", { reference, conversationId, comment: ATTORNEY_COMMENT, basis: "own" }),
      ),
    ];
    for (const response of responses) {
      expect(response.status).toBeLessThan(300);
      expectNothingInternal(await response.text());
    }
    // The internal material is still there for staff.
    expect((await internalOf(reference)).comments).toHaveLength(2);
  });

  it("is refused every staff route, with nothing internal in the refusal", async () => {
    const { reference } = await commentedReport();
    await addInternalComment(handle.db, { reference, personaId: "triager", body: TRIAGER_NOTE });
    await addInternalUpvote(handle.db, { reference, personaId: "triager" });
    await escalate(handle.db, { reference, personaId: "triager", reason: ESCALATION_REASON });

    const staffDeps = {
      getVisitor: () => ({ access: "granted" as const, persona: attorney }),
      getDb: () => handle.db,
    };
    const context = { params: Promise.resolve({ reference }) };
    const url = `http://localhost/api/inbox/reports/${reference}`;
    const internal = createInternalHandlers(staffDeps);
    const responses = [
      await createInboxHandlers(staffDeps).GET(new Request("http://localhost/api/inbox/reports")),
      await createTriageCardHandlers(staffDeps).GET(new Request(url), context),
      await internal.comment(post(`/api/inbox/reports/${reference}/internal-comments`, { body: "Hello" }), context),
      await internal.upvote(new Request(`${url}/upvote`, { method: "PUT" }), context),
      await internal.removeUpvote(new Request(`${url}/upvote`, { method: "DELETE" }), context),
      await internal.escalate(post(`/api/inbox/reports/${reference}/escalation`, { reason: "Now" }), context),
    ];
    for (const response of responses) {
      expect(response.status).toBe(403);
      const body = await response.text();
      expect(JSON.parse(body)).toEqual({
        error: { code: "forbidden", message: "The persona you are acting as may not do this." },
      });
      expectNothingInternal(body);
    }
    // Her attempts changed nothing.
    expect(await internalOf(reference)).toMatchObject({
      comments: [{ body: TRIAGER_NOTE }],
      upvotes: { tally: 1 },
    });
  });
});
