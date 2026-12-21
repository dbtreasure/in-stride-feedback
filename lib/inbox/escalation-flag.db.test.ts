// The Inbox's escalation flag, against the real local Postgres with the demo
// data seeded. Removes only the conversations and reports it made.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona, type Persona, type PersonaId } from "@/lib/access/persona";
import { connect, type DbHandle } from "@/lib/db/client";
import { conversations, reports } from "@/lib/db/schema";
import { createReportHandlers } from "@/lib/reports/handler";
import { listReports, saveRating } from "@/lib/reports/store";
import { escalate, escalatedReferences } from "@/lib/triage/internal";
import { createInboxHandlers } from "./handler";

let handle: DbHandle;
const made: string[] = [];
const attorney = findPersona("attorney") as Persona;
const REASON = "Walrus-reason: the firm's trial ends on Friday.";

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

/** A report from Maya Chen, in a conversation of its own. */
async function report() {
  const conversationId = randomUUID();
  made.push(conversationId);
  const { report: saved } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId,
    attorneyId: attorney.attorneyId ?? undefined,
  });
  return { conversationId, reference: saved.reference };
}

interface InboxRow {
  reference: string;
  escalated?: boolean;
}

async function inboxAs(personaId: PersonaId) {
  const { GET } = createInboxHandlers({
    getVisitor: () => ({ access: "granted", persona: findPersona(personaId) }),
    getDb: () => handle.db,
  });
  return GET(new Request("http://localhost/api/inbox/reports"));
}

describe("the Inbox's escalation flag (real Postgres, seeded demo data)", () => {
  it("reads which of the given reports are escalated, for the Inbox and the board", async () => {
    const escalated = await report();
    const quiet = await report();
    await escalate(handle.db, { reference: escalated.reference, personaId: "triager", reason: REASON });

    expect(
      await escalatedReferences(handle.db, [escalated.reference, quiet.reference, "ESQ-00000000"]),
    ).toEqual(new Set([escalated.reference]));
    expect(await escalatedReferences(handle.db, [quiet.reference])).toEqual(new Set());
    expect(await escalatedReferences(handle.db, [])).toEqual(new Set());
  });

  it.each(["triager", "product_owner"] as const)(
    "flags the escalated report, and no other, for the %s without giving the reason",
    async (personaId) => {
      const escalated = await report();
      const quiet = await report();
      await escalate(handle.db, { reference: escalated.reference, personaId: "triager", reason: REASON });

      const response = await inboxAs(personaId);
      expect(response.status).toBe(200);
      const body = await response.text();
      const rows = (JSON.parse(body) as { reports: InboxRow[] }).reports;
      const flagOf = (reference: string) =>
        rows.find((row) => row.reference === reference)?.escalated;

      expect(flagOf(escalated.reference)).toBe(true);
      expect(flagOf(quiet.reference)).toBe(false);
      // Who asked and why stay on the private triage card.
      expect(body).not.toMatch(/Walrus|trial ends|reason|requestedBy|Tomas Reyes/);
    },
  );

  it("leaves the Inbox's order, and everything else in each row, as it was", async () => {
    // Three reports; the oldest is the one escalated.
    const oldest = await report();
    await report();
    await report();
    const listedBefore = await listReports(handle.db);
    const before = (await (await inboxAs("product_owner")).json()) as { reports: InboxRow[] };

    await escalate(handle.db, { reference: oldest.reference, personaId: "triager", reason: REASON });

    const after = (await (await inboxAs("product_owner")).json()) as { reports: InboxRow[] };
    expect(after.reports.map((row) => row.reference)).toEqual(
      before.reports.map((row) => row.reference),
    );
    expect(after.reports.map((row) => ({ ...row, escalated: false }))).toEqual(
      before.reports.map((row) => ({ ...row, escalated: false })),
    );
    expect(after.reports.find((row) => row.reference === oldest.reference)?.escalated).toBe(true);
    expect(await listReports(handle.db)).toEqual(listedBefore);
  });

  it("is in nothing the attorney is given, and she is still refused the Inbox", async () => {
    const mine = await report();
    await escalate(handle.db, { reference: mine.reference, personaId: "triager", reason: REASON });

    const refused = await inboxAs("attorney");
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toMatch(/escalat|urgent|Walrus/i);

    const attorneyRoutes = createReportHandlers({
      checkAccess: () => "granted" as const,
      getPersona: () => attorney,
      getDb: () => handle.db,
    });
    const own = await attorneyRoutes.GET(
      new Request(`http://localhost/api/reports?conversationId=${mine.conversationId}`),
    );
    expect(own.status).toBe(200);
    const ownBody = await own.text();
    expect(ownBody).toContain(mine.reference);
    expect(ownBody).not.toMatch(/escalat|urgent|Walrus/i);

    const retried = await attorneyRoutes.POST(
      new Request("http://localhost/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submissionKey: randomUUID(),
          rating: "fine",
          conversationId: mine.conversationId,
        }),
      }),
    );
    expect(retried.status).toBeLessThan(300);
    expect(await retried.text()).not.toMatch(/escalat|urgent|Walrus/i);
  });
});
