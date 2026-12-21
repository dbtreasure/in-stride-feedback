// The Review changes route against the real local Postgres: what the product
// owner saves, and that a triager's or an attorney's request changes nothing.
// Removes only the reports it made.
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { connect, type DbHandle } from "@/lib/db/client";
import { reports, workItemPlacements, workItemRankings } from "@/lib/db/schema";
import { demoAttorneys } from "@/lib/demo/data.mjs";
import { placeReport } from "@/lib/groups/store";
import { listWorkItems } from "@/lib/kanban/store";
import type { WorkItem } from "@/lib/kanban/view";
import { saveRating } from "@/lib/reports/store";
import { createPrioritizationHandlers } from "./handler";

let handle: DbHandle;
const made: string[] = [];
/** Greybridge ($18,000) and the trial firm ($0): one firm each, so Revenue orders them and Reach ties. */
let large: string;
let trial: string;

async function workItem(attorneyIndex: number): Promise<string> {
  const { report } = await saveRating(handle.db, {
    submissionKey: randomUUID(),
    rating: "not_good",
    source: "form",
    conversationId: randomUUID(),
    attorneyId: demoAttorneys({})[attorneyIndex]?.id,
  });
  made.push(report.id);
  await placeReport(handle.db, {
    reference: report.reference,
    placement: { kind: "stand_alone" },
    personaId: "triager",
  });
  return `report:${report.reference}`;
}

beforeAll(async () => {
  handle = connect(process.env.DATABASE_URL);
  expect(await listWorkItems(handle.db, "product_owner")).toEqual([]);
  trial = await workItem(0);
  large = await workItem(10);
});

afterAll(async () => {
  if (made.length > 0) await handle.db.delete(reports).where(inArray(reports.id, made));
  await handle.close();
});

function save(persona: "attorney" | "triager" | "product_owner", body: unknown) {
  const visitor: Visitor = { access: "granted", persona: findPersona(persona) };
  const routes = createPrioritizationHandlers({ getVisitor: () => visitor, getDb: () => handle.db });
  return routes.saveChanges(
    new Request("http://localhost/api/kanban/changes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

const stored = async () => ({
  placements: await handle.db.select().from(workItemPlacements),
  rankings: await handle.db.select().from(workItemRankings),
});

describe("the Review changes route (real Postgres)", () => {
  it.each(["triager", "product_owner"] as const)(
    "refuses an attorney then accepts the same request from %s",
    async (role) => {
      const body = {
        profile: "revenue",
        expected: [
          { item: large, lane: "to_do" },
          { item: trial, lane: "backlog" },
        ],
      };
      await handle.db.delete(workItemRankings).where(inArray(workItemRankings.reportId, made));
      await handle.db.delete(workItemPlacements).where(inArray(workItemPlacements.reportId, made));
      expect((await save("attorney", body)).status).toBe(403);
      expect(await stored()).toEqual({ placements: [], rankings: [] });

      const response = await save(role, body);
      expect(response.status).toBe(200);
      const answer = (await response.json()) as { saved: number; items: WorkItem[] };
      expect(answer.saved).toBe(2);
      expect(answer.items.find((item) => item.key === large)).toMatchObject({
        lane: "to_do",
        draft: false,
        ranking: { profile: "revenue", position: 1 },
      });
      // The triager now sees what was saved.
      const seen = await listWorkItems(handle.db, "triager");
      expect(seen.find((item) => item.key === trial)).toMatchObject({
        lane: "backlog",
        ranking: { profile: "revenue", position: 2 },
      });
    }
  );

  it("answers 409 and saves nothing when the reviewed placements are not the board's", async () => {
    const before = await stored();
    const response = await save("product_owner", {
      profile: "revenue",
      expected: [
        { item: trial, lane: "to_do" },
        { item: large, lane: "backlog" },
      ],
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("stale");
    expect(await stored()).toEqual(before);
  });
});
