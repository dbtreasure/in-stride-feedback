// The rules for the single comment on a report, against the real local
// Postgres. Removes only the conversations and reports it made.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Classifier } from "@/lib/ai/classifier";
import { appendMessage, classifyLatestTurn } from "@/lib/conversations/store";
import { connect, type DbHandle } from "@/lib/db/client";
import { conversations, reports, type ReportRating } from "@/lib/db/schema";
import { addComment, InvalidReportInputError, saveRating } from "./store";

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
      reason: "Private reasoning that stays with staff.",
      suggestions: SUGGESTIONS,
    };
  },
};

/** A report answering a feedback prompt whose trigger holds SUGGESTIONS. */
async function promptReport(rating: ReportRating) {
  const { db } = handle;
  const conversationId = randomUUID();
  made.push(conversationId);
  await appendMessage(db, { id: randomUUID(), conversationId, role: "user", content: "ask" });
  await appendMessage(db, { id: randomUUID(), conversationId, role: "assistant", content: "reply" });
  const { prompt } = await classifyLatestTurn(db, classifier, conversationId);
  if (!prompt) throw new Error("Expected a feedback prompt.");
  const { report } = await saveRating(db, {
    submissionKey: randomUUID(),
    rating,
    source: "prompt",
    conversationId,
    promptId: prompt.id,
  });
  return { conversationId, reference: report.reference };
}

/** A report from the feedback form: no task, no prompt, no suggestion. */
async function formReport(rating: ReportRating) {
  const conversationId = randomUUID();
  made.push(conversationId);
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating,
    source: "form",
    conversationId,
  });
  return { conversationId, reference: report.reference };
}

async function stored(reference: string) {
  const [row] = await handle.db
    .select()
    .from(reports)
    .where(eq(reports.reference, reference));
  return row;
}

describe("commenting on a report (real Postgres)", () => {
  it("records a suggestion sent unchanged as accepted", async () => {
    const target = await promptReport("not_good");
    const result = await addComment(handle.db, {
      ...target,
      comment: "  It skipped two of the five files.  ",
      basis: "suggestion",
    });
    expect(result.status).toBe("saved");
    expect(await stored(target.reference)).toMatchObject({
      rating: "not_good",
      comment: "It skipped two of the five files.",
      commentSource: "accepted",
    });
    expect((await stored(target.reference))?.commentedAt).toBeInstanceOf(Date);
  });

  it("records a changed suggestion as edited", async () => {
    const target = await promptReport("great");
    await addComment(handle.db, {
      ...target,
      comment: "The matrix covered every file, and quickly.",
      basis: "suggestion",
    });
    expect(await stored(target.reference)).toMatchObject({
      comment: "The matrix covered every file, and quickly.",
      commentSource: "edited",
    });
  });

  it("records the attorney's own words as written", async () => {
    const target = await promptReport("fine");
    await addComment(handle.db, {
      ...target,
      comment: "I wanted page numbers.",
      basis: "own",
    });
    expect((await stored(target.reference))?.commentSource).toBe("written");
  });

  it("decides authorship from the stored suggestion, not from what the browser claims", async () => {
    // Typed out word for word: it is still the suggestion, sent unchanged.
    const retyped = await promptReport("terrible");
    await addComment(handle.db, {
      ...retyped,
      comment: "It got the facts wrong.",
      basis: "own",
    });
    expect((await stored(retyped.reference))?.commentSource).toBe("accepted");

    // The suggestion for another rating is not this report's suggestion.
    const other = await promptReport("terrible");
    await addComment(handle.db, {
      ...other,
      comment: SUGGESTIONS.great,
      basis: "own",
    });
    expect((await stored(other.reference))?.commentSource).toBe("written");

    // A form report was never offered a suggestion, whatever is claimed.
    const form = await formReport("not_good");
    await addComment(handle.db, {
      ...form,
      comment: "The export lost my headings.",
      basis: "suggestion",
    });
    expect(await stored(form.reference)).toMatchObject({
      comment: "The export lost my headings.",
      commentSource: "written",
    });
  });

  it("takes exactly one comment: a repeat is already saved, a different one is refused", async () => {
    const target = await promptReport("not_good");
    const first = { ...target, comment: "It missed the invoices.", basis: "own" as const };

    expect((await addComment(handle.db, first)).status).toBe("saved");
    const before = await stored(target.reference);

    // The same words again, as a retry after a lost response would send.
    expect((await addComment(handle.db, first)).status).toBe("saved");
    expect(
      (await addComment(handle.db, { ...first, basis: "suggestion" })).status,
    ).toBe("saved");

    const second = await addComment(handle.db, {
      ...target,
      comment: SUGGESTIONS.not_good,
      basis: "suggestion",
    });
    expect(second.status).toBe("already_commented");

    // Nothing about the first comment moved.
    expect(await stored(target.reference)).toEqual(before);
    expect(before).toMatchObject({
      comment: "It missed the invoices.",
      commentSource: "written",
    });
  });

  it("keeps one of two different comments sent at the same moment", async () => {
    const target = await formReport("fine");
    const comments = ["First thought.", "Second thought.", "Third thought."];
    const results = await Promise.all(
      comments.map((comment) =>
        addComment(handle.db, { ...target, comment, basis: "own" }),
      ),
    );
    expect(results.filter((r) => r.status === "saved")).toHaveLength(1);
    expect(results.filter((r) => r.status === "already_commented")).toHaveLength(2);
    const winner = results.find((r) => r.status === "saved");
    expect((await stored(target.reference))?.comment).toBe(
      winner?.status === "saved" ? winner.report.comment : undefined,
    );
  });

  it("finds no report to comment on from another conversation", async () => {
    const target = await formReport("great");
    for (const conversationId of [randomUUID(), "not-a-conversation"]) {
      expect(
        await addComment(handle.db, {
          reference: target.reference,
          conversationId,
          comment: "Not mine to say.",
          basis: "own",
        }),
      ).toEqual({ status: "not_found" });
    }
    expect(
      await addComment(handle.db, {
        reference: "ESQ-00000000",
        conversationId: target.conversationId,
        comment: "Hello",
        basis: "own",
      }),
    ).toEqual({ status: "not_found" });
    expect((await stored(target.reference))?.comment).toBeNull();
  });

  it("rejects an empty or oversized comment without writing", async () => {
    const target = await formReport("fine");
    for (const comment of ["", "   \n ", "x".repeat(4001)]) {
      await expect(
        addComment(handle.db, { ...target, comment, basis: "own" }),
      ).rejects.toBeInstanceOf(InvalidReportInputError);
    }
    await expect(
      addComment(handle.db, { ...target, comment: "ok", basis: "theirs" as never }),
    ).rejects.toBeInstanceOf(InvalidReportInputError);
    expect((await stored(target.reference))?.comment).toBeNull();
  });
});
