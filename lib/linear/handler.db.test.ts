// The Linear handoff routes against the real local Postgres with the fake
// Linear: what the product owner's requests do, and what a triager is then
// shown. No call leaves this machine. Removes only the reports it made.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { connect, type DbHandle } from "@/lib/db/client";
import { reports } from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { placeReport } from "@/lib/groups/store";
import { createKanbanHandlers } from "@/lib/kanban/handler";
import { placeWorkItem } from "@/lib/kanban/store";
import type { WorkItem } from "@/lib/kanban/view";
import { saveRating, setComment } from "@/lib/reports/store";
import { fakeLinear, fakeLinearControl } from "./fake-linear";
import { createHandoffHandlers } from "./handler";
import type { DraftView } from "./handoff";
import type { LinearPort } from "./port";

let handle: DbHandle;
const made: string[] = [];

beforeAll(() => {
  handle = connect(process.env.DATABASE_URL);
});

beforeEach(() => fakeLinearControl.reset());

afterAll(async () => {
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.close();
});

async function stagedWorkItem(comment: string): Promise<string> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId: demoAttorneys({})[3]?.id,
  });
  made.push(report.id);
  await setComment(handle.db, { reference: report.reference, comment, source: "written" });
  await placeReport(handle.db, { reference: report.reference, placement: { kind: "stand_alone" }, personaId: "triager" });
  const key = `report:${report.reference}`;
  await placeWorkItem(handle.db, { key, lane: "to_do", personaId: "product_owner" });
  return key;
}

function owner(getLinear: () => Promise<LinearPort> = async () => fakeLinear, availability: "available" | "not_configured" = "available") {
  const visitor: Visitor = { access: "granted", persona: findPersona("product_owner") };
  const routes = createHandoffHandlers({
    getVisitor: () => visitor,
    getDb: () => handle.db,
    getLinear,
    availability: () => availability,
    destination: () => ({ teamName: "Core", projectName: "in-stride-feedback" }),
    logError: () => {},
  });
  const request = (method: string, body: unknown) =>
    new Request("http://localhost/api/kanban/handoff", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    prepare: (items: string[]) => routes.prepare(request("POST", { items })),
    save: (drafts: unknown[]) => routes.save(request("PUT", { drafts })),
    confirm: (drafts: unknown[]) => routes.confirm(request("POST", { drafts })),
  };
}

async function triagerBoard(): Promise<Map<string, WorkItem>> {
  const visitor: Visitor = { access: "granted", persona: findPersona("triager") };
  const routes = createKanbanHandlers({ getVisitor: () => visitor, getDb: () => handle.db });
  const response = await routes.getBoard(new Request("http://localhost/api/kanban"));
  return new Map(((await response.json()) as { items: WorkItem[] }).items.map((item) => [item.key, item]));
}

const fields = ({ id, title, description, priority }: DraftView) => ({ id, title, description, priority });

describe("Linear handoff routes (real Postgres, fake Linear)", () => {
  it("draft and save without creating anything; only confirming creates the issue a triager then sees linked", async () => {
    const key = await stagedWorkItem("Exports stall at 90 percent.");
    const routes = owner();

    const prepared = await routes.prepare([key]);
    expect(prepared.status).toBe(200);
    const body = (await prepared.json()) as { drafts: DraftView[]; refused: unknown[]; linear: unknown };
    expect(body.refused).toEqual([]);
    expect(body.linear).toEqual({ availability: "available", teamName: "Core", projectName: "in-stride-feedback" });
    const [draft] = body.drafts;
    expect(draft).toMatchObject({ itemKey: key, status: "draft", plannedLane: "to_do" });

    // Saving the wording, and moving the draft to Backlog, is internal only.
    const saved = await routes.save([{ ...fields(draft!), title: "Investigate stalled exports", priority: 2, plannedLane: "backlog" }]);
    expect(((await saved.json()) as { drafts: DraftView[] }).drafts[0]).toMatchObject({
      title: "Investigate stalled exports",
      priority: 2,
      status: "draft",
      plannedLane: "backlog",
    });
    expect(fakeLinearControl.received()).toEqual([]);
    expect((await triagerBoard()).get(key)).toMatchObject({ lane: "backlog", draft: false, linear: null });

    const confirmed = await routes.confirm([{ ...fields(draft!), title: "Investigate stalled exports", priority: 2 }]);
    expect(confirmed.status).toBe(200);
    const [linked] = ((await confirmed.json()) as { drafts: DraftView[] }).drafts;
    expect(linked).toMatchObject({ status: "linked", issue: { identifier: expect.stringMatching(/^CORE-\d+$/) } });
    expect(fakeLinearControl.issues().map((issue) => issue.received)).toEqual([
      { id: draft!.id, title: "Investigate stalled exports", description: draft!.description, priority: 2, status: "backlog" },
    ]);
    expect((await triagerBoard()).get(key)).toMatchObject({
      lane: "backlog",
      locked: true,
      linear: { identifier: linked?.issue?.identifier, url: linked?.issue?.url, priority: 2 },
    });
  });

  it("create nothing when the request is repeated for a work item that is already linked", async () => {
    const key = await stagedWorkItem("Tables lose their borders.");
    const routes = owner();
    const [draft] = ((await (await routes.prepare([key])).json()) as { drafts: DraftView[] }).drafts;
    expect((await routes.confirm([fields(draft!)])).status).toBe(200);
    expect(fakeLinearControl.issues()).toHaveLength(1);

    const again = ((await (await routes.prepare([key])).json()) as { drafts: DraftView[] }).drafts;
    expect(again.map((row) => [row.id, row.status])).toEqual([[draft!.id, "linked"]]);
    const repeated = await routes.confirm([{ ...fields(draft!), title: "A second one" }]);
    expect(repeated.status).toBe(200);
    expect(((await repeated.json()) as { drafts: DraftView[] }).drafts[0]).toMatchObject({ status: "linked", title: draft!.title });
    expect(fakeLinearControl.issues()).toHaveLength(1);
    expect(fakeLinearControl.received()).toHaveLength(1);
  });

  it("answer a failed creation with the draft intact, and create nothing at all when Linear is not set up", async () => {
    const key = await stagedWorkItem("Citations lose their links.");
    const [draft] = ((await (await owner().prepare([key])).json()) as { drafts: DraftView[] }).drafts;

    const unconfigured = owner(async () => {
      throw new Error("not configured");
    }, "not_configured");
    expect(((await (await unconfigured.prepare([key])).json()) as { linear: { availability: string } }).linear.availability).toBe("not_configured");
    const refused = await unconfigured.confirm([fields(draft!)]);
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("linear_unavailable");

    fakeLinearControl.setScript([{ fail: true }]);
    const failed = await owner().confirm([{ ...fields(draft!), title: "Keep citation links" }]);
    expect(failed.status).toBe(200);
    expect(((await failed.json()) as { drafts: DraftView[] }).drafts[0]).toMatchObject({
      id: draft!.id,
      status: "rejected",
      title: "Keep citation links",
      issue: null,
      error: expect.stringMatching(/^Not created\./),
    });
    expect(fakeLinearControl.issues()).toEqual([]);
    expect((await triagerBoard()).get(key)).toMatchObject({ lane: "to_do", draft: false, linear: null });
  });
});
