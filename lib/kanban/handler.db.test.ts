// The Kanban routes against the real local Postgres: what each role is shown
// and what the product owner saves. Removes only the reports it made.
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

/** A report that stands alone; its work item key. */
async function workItem(): Promise<string> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId: demoAttorneys({})[3]?.id,
  });
  made.push(report.id);
  await placeReport(handle.db, {
    reference: report.reference,
    placement: { kind: "stand_alone" },
    personaId: "triager",
  });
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
  it("save the product owner's hold, and refuse the same request from a triager with nothing changed", async () => {
    const key = await workItem();

    const refused = await as("triager").place(key, "not_now");
    expect(refused.status).toBe(403);
    expect((await as("product_owner").board()).get(key)?.lane).toBe("needs_decision");

    const saved = await as("product_owner").place(key, "not_now");
    expect(saved.status).toBe(200);
    expect((await as("product_owner").items(saved)).get(key)).toMatchObject({ lane: "not_now", draft: false });
    expect((await as("triager").board()).get(key)).toMatchObject({ lane: "not_now", draft: false });
  });

  it("show a placement the owner has not confirmed to the owner and hide it from the triager", async () => {
    const key = await workItem();
    const staged = await as("product_owner").place(key, "backlog");
    expect(staged.status).toBe(200);
    expect((await as("product_owner").items(staged)).get(key)).toMatchObject({ lane: "backlog", draft: true });

    const triagers = await as("triager").board();
    expect(triagers.get(key)).toMatchObject({ lane: "needs_decision", draft: false });
    expect(JSON.stringify([...triagers.values()].filter((item) => item.key === key))).not.toContain("backlog");

    // The triager cannot discard it either; the owner can.
    expect((await as("triager").discard()).status).toBe(403);
    expect((await as("product_owner").board()).get(key)?.draft).toBe(true);
    expect((await as("product_owner").discard()).status).toBe(200);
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
