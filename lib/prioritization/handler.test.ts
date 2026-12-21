import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createPrioritizationHandlers } from "./handler";

// Refusals only: none of these may reach a database. What the product owner
// saves is covered against real Postgres in handler.db.test.ts.

const KEY = "report:ESQ-0123ABCD";

function routesFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const routes = createPrioritizationHandlers({ getVisitor: () => visitor, getDb, logError: vi.fn() });
  const save = (body: unknown) =>
    routes.saveChanges(
      new Request("http://localhost/api/kanban/changes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  return { getDb, save };
}

/** Applying a preview, and saving a reorder made by hand with no profile. */
const WRITES = [
  { profile: "reach", expected: [{ item: KEY, lane: "to_do" }] },
  { profile: "revenue", expected: [{ item: KEY, lane: "to_do" }] },
  { profile: null, expected: [] },
];

async function expectRefused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error: { code: string }; items?: unknown };
  expect(body.error.code).toBe(code);
  expect(body.items).toBeUndefined();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
}

describe("the Review changes route", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a triager", { access: "granted", persona: findPersona("triager") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuses %s before the request is read or the database opened", async (_, visitor, status, code) => {
    const { getDb, save } = routesFor(visitor);
    for (const body of WRITES) await expectRefused(await save(body), status, code);
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ["no body", null],
    ["a profile that does not exist", { profile: "risk", expected: [] }],
    ["a lane a profile never proposes", { profile: "reach", expected: [{ item: KEY, lane: "not_now" }] }],
    ["no reviewed placements", { profile: "reach" }],
  ])("refuses the product owner %s without touching the database", async (_, body) => {
    const { getDb, save } = routesFor({ access: "granted", persona: findPersona("product_owner") });
    await expectRefused(await save(body), 400, "invalid_request");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("answers 503 when the board cannot be read", async () => {
    const { save } = routesFor({ access: "granted", persona: findPersona("product_owner") });
    await expectRefused(await save({ profile: null, expected: [] }), 503, "unavailable");
  });
});
