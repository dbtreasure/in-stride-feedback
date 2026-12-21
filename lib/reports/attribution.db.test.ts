// Attribution of reports to the acting attorney and firm, against the real
// local Postgres with the demo data seeded (`npm run db:seed`). Removes only
// the reports it created.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona, type Persona } from "@/lib/access/persona";
import { connect, type DbHandle } from "@/lib/db/client";
import { reports } from "@/lib/db/schema";
import { createInboxHandlers } from "@/lib/inbox/handler";
import { createReportHandlers, type ReportView } from "./handler";
import { InvalidReportInputError, listReports, saveRating } from "./store";

let handle: DbHandle;
const conversations: string[] = [];
const attorney = findPersona("attorney") as Persona;
const triager = findPersona("triager") as Persona;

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
    await handle.db.delete(reports).where(inArray(reports.conversationId, conversations));
  }
  await handle.close();
});

function rate(persona: Persona | null, conversationId: string, submissionKey = randomUUID()) {
  const { POST } = createReportHandlers({
    checkAccess: () => "granted",
    getPersona: () => persona,
    getDb: () => handle.db,
  });
  return POST(
    new Request("http://localhost/api/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submissionKey, rating: "not_good", conversationId }),
    }),
  );
}

async function inboxAs(persona: Persona | null) {
  const { GET } = createInboxHandlers({
    getVisitor: () => ({ access: "granted", persona }),
    getDb: () => handle.db,
  });
  return GET(new Request("http://localhost/api/inbox/reports"));
}

describe("report attribution (real Postgres, seeded demo data)", () => {
  it("a rating from the attorney persona reaches the Inbox once, under her name and firm", async () => {
    const conversationId = newConversation();
    const submissionKey = randomUUID();

    const saved = await rate(attorney, conversationId, submissionKey);
    expect(saved.status).toBe(201);
    const { report } = (await saved.json()) as { report: ReportView };
    // The attorney's browser is told nothing about attribution.
    expect(report).toEqual({ reference: report.reference, rating: "not_good" });

    // A retry of the same submission is the same report.
    expect((await rate(attorney, conversationId, submissionKey)).status).toBe(200);

    const inbox = await inboxAs(triager);
    expect(inbox.status).toBe(200);
    const listed = ((await inbox.json()) as { reports: { reference: string }[] }).reports.filter(
      (row) => row.reference === report.reference,
    );
    expect(listed).toEqual([
      {
        reference: report.reference,
        source: "form",
        rating: "not_good",
        comment: null,
        commentSource: null,
        conversationId,
        attorneyName: "Maya Chen",
        firmName: "Northline Legal",
        createdAt: expect.any(String),
        // Staff-only: nobody has escalated it.
        escalated: false,
        // Made in Esquire, so neither an unknown sender nor a follow-up.
        unknownSender: false,
        followUpOf: null,
      },
    ]);
  });

  it("a staff persona, or a visitor with no persona, cannot send a report", async () => {
    for (const persona of [triager, findPersona("product_owner"), null]) {
      const conversationId = newConversation();
      const response = await rate(persona, conversationId);
      expect(response.status).toBe(403);
      expect(
        (await listReports(handle.db)).filter((row) => row.conversationId === conversationId),
      ).toEqual([]);
    }
  });

  it("lists the newest report first", async () => {
    const [older, newer] = [newConversation(), newConversation()];
    await rate(attorney, older);
    await rate(attorney, newer);
    const order = (await listReports(handle.db))
      .map((row) => row.conversationId)
      .filter((id) => id === older || id === newer);
    expect(order).toEqual([newer, older]);
  });

  it("refuses to attribute a report to an attorney who does not exist", async () => {
    const conversationId = newConversation();
    await expect(
      saveRating(handle.db, {
        submissionKey: randomUUID(),
        rating: "fine",
        source: "form",
        conversationId,
        attorneyId: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(InvalidReportInputError);
    expect(
      (await listReports(handle.db)).filter((row) => row.conversationId === conversationId),
    ).toEqual([]);
  });
});
