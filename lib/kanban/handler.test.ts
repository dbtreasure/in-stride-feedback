import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createKanbanHandlers } from "./handler";

// Refusals only: none of these may reach a database. What staff are shown and
// what the product owner can save is covered against real Postgres in
// handler.db.test.ts.

const KEY = "report:ESQ-0123ABCD";

function routesFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const routes = createKanbanHandlers({ getVisitor: () => visitor, getDb, logError: vi.fn() });
  const request = (method: string, body?: unknown) =>
    new Request("http://localhost/api/kanban", {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    getDb,
    read: () => routes.getBoard(request("GET")),
    writes: () => [
      routes.place(request("POST", { item: KEY, lane: "not_now" })),
      routes.discardDrafts(request("DELETE")),
    ],
  };
}

async function expectRefused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error: { code: string }; items?: unknown };
  expect(body.error.code).toBe(code);
  expect(body.items).toBeUndefined();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
}

describe("Kanban routes", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuse %s entirely, without touching the database", async (_, visitor, status, code) => {
    const { getDb, read, writes } = routesFor(visitor);
    for (const response of [await read(), ...(await Promise.all(writes()))]) {
      await expectRefused(response, status, code);
    }
    expect(getDb).not.toHaveBeenCalled();
  });

  it("let a triager place work items like a product owner: the request reaches the board's data", async () => {
    const { getDb, writes } = routesFor({ access: "granted", persona: findPersona("triager") });
    // The database is not set up in this test, so reaching it answers 503 rather than a refusal.
    for (const response of await Promise.all(writes())) await expectRefused(response, 503, "unavailable");
    expect(getDb).toHaveBeenCalled();
  });

  it("answer the product owner's malformed placement with 400, not a write", async () => {
    const getDb = vi.fn<() => Db>(() => {
      throw new Error("the database must not be opened for a malformed request");
    });
    const routes = createKanbanHandlers({
      getVisitor: () => ({ access: "granted", persona: findPersona("product_owner") }),
      getDb,
      logError: vi.fn(),
    });
    for (const body of [{ item: KEY, lane: "in_progress" }, { item: KEY, lane: "completed" }, { lane: "not_now" }, "x"]) {
      const response = await routes.place(
        new Request("http://localhost/api/kanban/placements", { method: "POST", body: JSON.stringify(body) }),
      );
      await expectRefused(response, 400, "invalid_request");
    }
    expect(getDb).not.toHaveBeenCalled();
  });
});
