// Route-level behaviour against the real local Postgres. Removes only the
// rows it created.
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, type DbHandle } from "@/lib/db/client";
import { getReportContext } from "@/lib/inbox/rows";
import { reports } from "@/lib/db/schema";
import { createReportHandlers, type ReportView } from "./handler";

let handle: DbHandle;
const conversations: string[] = [];

function newConversation(): string {
  const id = randomUUID();
  conversations.push(id);
  return id;
}

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

afterAll(async () => {
  if (conversations.length > 0) {
    await handle.db
      .delete(reports)
      .where(inArray(reports.conversationId, conversations));
  }
  await handle.close();
});

function handlers() {
  return createReportHandlers({
    checkAccess: () => "granted",
    getDb: () => handle.db,
  });
}

function post(body: unknown): Request {
  return new Request("http://localhost/api/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function get(conversationId: string): Request {
  return new Request(
    `http://localhost/api/reports?conversationId=${conversationId}`,
  );
}

async function reportOf(response: Response): Promise<ReportView | null> {
  return ((await response.json()) as { report: ReportView | null }).report;
}

describe("feedback form reports (real Postgres)", () => {
  it("keeps the original recording staff-only across retries and ignores invalid links", async () => {
    const { POST } = handlers();
    const recordingId = randomUUID();
    const submission = { submissionKey: randomUUID(), conversationId: newConversation(), rating: "fine", recordingId };
    const saved = await reportOf(await POST(post(submission)));
    expect(saved).not.toHaveProperty("recordingId");
    await POST(post({ ...submission, recordingId: randomUUID() }));
    expect((await getReportContext(handle.db, saved!.reference))?.recordingId).toBe(recordingId);
    const unlinked = await reportOf(await POST(post({
      ...submission, submissionKey: randomUUID(), conversationId: newConversation(), recordingId: "https://example.org",
    })));
    expect(unlinked?.reference).toBeTruthy();
    expect(await getReportContext(handle.db, unlinked!.reference)).not.toHaveProperty("recordingId");
  });

  it("saves one report for a rating, however often the submission repeats", async () => {
    const { GET, POST } = handlers();
    const conversationId = newConversation();
    const submission = {
      submissionKey: randomUUID(),
      rating: "not_good",
      conversationId,
    };

    expect(await reportOf(await GET(get(conversationId)))).toBeNull();

    const first = await POST(post(submission));
    expect(first.status).toBe(201);
    const saved = await reportOf(first);
    expect(saved).toEqual({
      reference: expect.stringMatching(/^ESQ-[0-9A-HJKMNP-TV-Z]{8}$/),
      rating: "not_good",
    });

    // A retry, and a retry that somehow carries another rating.
    const retry = await POST(post(submission));
    expect(retry.status).toBe(200);
    expect(await reportOf(retry)).toEqual(saved);
    const changed = await POST(post({ ...submission, rating: "great" }));
    expect(await reportOf(changed)).toEqual(saved);

    // Concurrent repeats, as from a double click.
    const burst = await Promise.all(
      Array.from({ length: 6 }, () => POST(post(submission))),
    );
    for (const response of burst) {
      expect(await reportOf(response)).toEqual(saved);
    }

    // What a reload reads back.
    expect(await reportOf(await GET(get(conversationId)))).toEqual(saved);

    const rows = await handle.db
      .select()
      .from(reports)
      .where(eq(reports.conversationId, conversationId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: "form",
      rating: "not_good",
      conversationId,
      comment: null,
    });
  });

  it("keeps separate submissions as separate reports and shows the latest", async () => {
    const { GET, POST } = handlers();
    const conversationId = newConversation();
    const first = await reportOf(
      await POST(
        post({ submissionKey: randomUUID(), rating: "fine", conversationId }),
      ),
    );
    const second = await reportOf(
      await POST(
        post({ submissionKey: randomUUID(), rating: "great", conversationId }),
      ),
    );
    expect(second?.reference).not.toBe(first?.reference);
    expect(await reportOf(await GET(get(conversationId)))).toEqual(second);
  });

  it("shows nothing from another conversation", async () => {
    const { GET, POST } = handlers();
    await POST(
      post({
        submissionKey: randomUUID(),
        rating: "terrible",
        conversationId: newConversation(),
      }),
    );
    expect(await reportOf(await GET(get(newConversation())))).toBeNull();
  });
});
