// The Kanban routes against the real local Postgres: what staff are shown and
// save, either role alike, and what an attorney is refused. Removes only the reports it made.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { connect, type DbHandle } from "@/lib/db/client";
import { reports } from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { placeReport } from "@/lib/groups/store";
import { saveRating } from "@/lib/reports/store";
import { createKanbanHandlers } from "./handler";
import type { WorkItem } from "./view";

let handle: DbHandle;
const made: string[] = [];

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

afterAll(async () => {
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.close();
});

/** A report as it arrives, or one a triager decided stands alone; its work item key. */
async function workItem(decided = true): Promise<string> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId: demoAttorneys({})[3]?.id,
  });
  made.push(report.id);
  if (decided) {
    await placeReport(handle.db, {
      reference: report.reference,
      placement: { kind: "stand_alone" },
      personaId: "triager",
    });
  }
  return `report:${report.reference}`;
}

function as(persona: "attorney" | "triager" | "product_owner") {
  const visitor: Visitor = { access: "granted", persona: findPersona(persona) };
  const routes = createKanbanHandlers({ getVisitor: () => visitor, getDb: () => handle.db });
  const request = (method: string, body?: unknown) =>
    new Request("http://localhost/api/kanban", {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const items = async (response: Response) =>
    new Map(((await response.json()) as { items: WorkItem[] }).items.map((item) => [item.key, item]));
  return {
    board: async () => items(await routes.getBoard(request("GET"))),
    place: (item: string, lane: string) => routes.place(request("POST", { item, lane })),
    discard: () => routes.discardDrafts(request("DELETE")),
    items,
  };
}

describe("Kanban routes (real Postgres)", () => {
  it("save Declined for either staff role, on a report nobody has triaged too, and refuse the attorney with nothing changed", async () => {
    const key = await workItem();
    const fresh = await workItem(false);

    const attorney = await as("attorney").place(key, "not_now");
    expect(attorney.status).toBe(403);
    expect((await as("product_owner").board()).get(key)?.lane).toBe("needs_decision");

    const saved = await as("triager").place(key, "not_now");
    expect(saved.status).toBe(200);
    expect((await as("triager").items(saved)).get(key)).toMatchObject({ lane: "not_now", draft: false });
    expect((await as("product_owner").board()).get(key)).toMatchObject({ lane: "not_now", draft: false });

    // A report straight from the attorney is already a card either role can place.
    expect((await as("triager").board()).get(fresh)).toMatchObject({ kind: "report", lane: "needs_decision" });
    expect((await as("product_owner").place(fresh, "not_now")).status).toBe(200);
    expect((await as("triager").board()).get(fresh)).toMatchObject({ lane: "not_now", draft: false });
  });

  it("show a placement nobody has confirmed as a draft to both staff roles, and let either discard it", async () => {
    const key = await workItem();
    const staged = await as("product_owner").place(key, "backlog");
    expect(staged.status).toBe(200);
    expect((await as("product_owner").items(staged)).get(key)).toMatchObject({ lane: "backlog", draft: true });
    expect((await as("triager").board()).get(key)).toMatchObject({
      lane: "backlog",
      draft: true,
      savedLane: "needs_decision",
    });

    // The attorney cannot discard it; a staff member of either role can.
    expect((await as("attorney").discard()).status).toBe(403);
    expect((await as("product_owner").board()).get(key)?.draft).toBe(true);
    expect((await as("triager").discard()).status).toBe(200);
    expect((await as("product_owner").board()).get(key)).toMatchObject({ lane: "needs_decision", draft: false });
  });

  it("answer 404 for something that is no work item and refuse the attorney the board", async () => {
    expect((await as("product_owner").place("report:ESQ-00000000", "not_now")).status).toBe(404);
    const attorney = createKanbanHandlers({
      getVisitor: () => ({ access: "granted", persona: findPersona("attorney") }),
      getDb: () => handle.db,
    });
    expect((await attorney.getBoard(new Request("http://localhost/api/kanban"))).status).toBe(403);
  });
});
