// The Inbox's reads against the real local Postgres with the demo data
// seeded. Removes only the conversations and reports it made.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona, type Persona } from "@/lib/access/persona";
import type { Classifier } from "@/lib/ai/classifier";
import { appendMessage, classifyLatestTurn } from "@/lib/conversations/store";
import { connect, type DbHandle } from "@/lib/db/client";
import { conversations, reports } from "@/lib/db/schema";
import { PROPOSE_TAGS_JOB } from "@/lib/jobs/kinds";
import { enqueueJob } from "@/lib/jobs/runner";
import { addComment, saveRating } from "@/lib/reports/store";
import { addReportTag, decideTagProposal, storeTagProposals } from "@/lib/tags/store";
import { addInternalComment } from "@/lib/triage/internal";
import { getChangeToken, getReportContext, listInboxRows } from "./rows";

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

const completeWork: Classifier = {
  async classifyTurn() {
    return {
      outcome: "complete_work",
      taskId: null,
      newTaskTitle: "Evidence matrix",
      reason: "The matrix covers all five files.",
      suggestions: { terrible: "a", not_good: "b", fine: "c", great: "d" },
    };
  },
};

async function promptedReport() {
  const conversationId = randomUUID();
  made.push(conversationId);
  await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "user", content: "Build a matrix." });
  await appendMessage(handle.db, { id: randomUUID(), conversationId, role: "assistant", content: "Here it is." });
  const turn = await classifyLatestTurn(handle.db, completeWork, conversationId);
  if (!turn.prompt) throw new Error("Complete work should have earned a feedback prompt.");
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "prompt",
    conversationId,
    promptId: turn.prompt.id,
    attorneyId: attorney.attorneyId ?? undefined,
  });
  return { report, conversationId };
}

async function formReport() {
  const conversationId = randomUUID();
  made.push(conversationId);
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "fine",
    source: "form",
    conversationId,
    attorneyId: attorney.attorneyId ?? undefined,
  });
  return { report, conversationId };
}

async function rowFor(reference: string) {
  const row = (await listInboxRows(handle.db)).find((candidate) => candidate.reference === reference);
  if (!row) throw new Error("The report should be listed.");
  return row;
}

describe("Inbox rows (real Postgres, seeded demo data)", () => {
  it("titles a report without a comment by its task, else by where it came from and its rating", async () => {
    const prompted = await promptedReport();
    const form = await formReport();

    expect(await rowFor(prompted.report.reference)).toMatchObject({
      title: "Evidence matrix",
      firmName: "Northline Legal",
      rating: "not_good",
      source: "prompt",
      needsTriage: true,
      escalated: false,
    });
    expect((await rowFor(form.report.reference)).title).toBe("Feedback form report · Fine");

    expect(await getReportContext(handle.db, prompted.report.reference)).toEqual({
      source: "prompt",
      taskTitle: "Evidence matrix",
      firmMonthlyRecurringRevenueCents: 0,
      needsTriage: true,
    });
    expect(await getReportContext(handle.db, "ESQ-00000000")).toBeNull();
    expect(await getReportContext(handle.db, "not a reference")).toBeNull();
  });

  it("needs triage until the report has a tag and no proposal waits", async () => {
    const { report } = await formReport();
    const on = { reference: report.reference, personaId: "triager" };
    expect((await rowFor(report.reference)).needsTriage).toBe(true);

    await addReportTag(handle.db, { ...on, tagId: "slow" });
    expect((await rowFor(report.reference)).needsTriage).toBe(false);

    const job = await handle.db.transaction((tx) =>
      enqueueJob(tx, { kind: PROPOSE_TAGS_JOB, reportId: report.id }),
    );
    await storeTagProposals(handle.db, {
      reportId: report.id,
      jobId: job.id,
      evidenceVersion: 1,
      proposals: [{ tagId: "praise", reason: "It reads as praise." }],
    });
    expect((await rowFor(report.reference)).needsTriage).toBe(true);

    await decideTagProposal(handle.db, { ...on, tagId: "praise", decision: "dismiss" });
    expect((await rowFor(report.reference)).needsTriage).toBe(false);
    expect((await getReportContext(handle.db, report.reference))?.needsTriage).toBe(false);
  });

  it("gives a change token that moves with the attorney's comment, a tag and internal material, and not otherwise", async () => {
    const { report, conversationId } = await formReport();
    const first = await getChangeToken(handle.db, report.reference);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(await getChangeToken(handle.db, report.reference)).toBe(first);

    await addComment(handle.db, {
      reference: report.reference,
      conversationId,
      comment: "Two files were skipped.",
      basis: "own",
    });
    const commented = await getChangeToken(handle.db, report.reference);
    expect(commented).not.toBe(first);

    await addReportTag(handle.db, { reference: report.reference, personaId: "triager", tagId: "slow" });
    const tagged = await getChangeToken(handle.db, report.reference);
    expect(tagged).not.toBe(commented);

    await addInternalComment(handle.db, { reference: report.reference, personaId: "triager", body: "Noted." });
    expect(await getChangeToken(handle.db, report.reference)).not.toBe(tagged);

    expect(await getChangeToken(handle.db, "ESQ-00000000")).toBeNull();
  });
});
