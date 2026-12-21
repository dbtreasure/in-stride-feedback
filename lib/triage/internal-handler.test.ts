import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createInternalHandlers } from "./internal-handler";

// Who may change a triage card's internal material. Refusals must not reach a
// database; a grant gets as far as opening it (unconfigured here, so 503).
// What is saved is covered against real Postgres in internal.db.test.ts.

const ACTIONS = ["comment", "upvote", "removeUpvote", "escalate"] as const;
type Action = (typeof ACTIONS)[number];

const REQUESTS: Record<Action, { path: string; method: string; body?: unknown }> = {
  comment: { path: "internal-comments", method: "POST", body: { body: "Same root cause." } },
  upvote: { path: "upvote", method: "PUT" },
  removeUpvote: { path: "upvote", method: "DELETE" },
  escalate: { path: "escalation", method: "POST", body: { reason: "The trial ends Friday." } },
};

function attempt(visitor: Visitor, action: Action) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const handlers = createInternalHandlers({ getVisitor: () => visitor, getDb, logError: vi.fn() });
  const { path, method, body } = REQUESTS[action];
  const request = new Request(`http://localhost/api/inbox/reports/ESQ-0123ABCD/${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    getDb,
    response: handlers[action](request, { params: Promise.resolve({ reference: "ESQ-0123ABCD" }) }),
  };
}

describe("internal material routes", () => {
  const refused: [string, Visitor, number, string][] = [
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ];

  describe.each(ACTIONS)("%s", (action) => {
    it.each(refused)("refuses %s without touching the database", async (_, visitor, status, code) => {
      const { getDb, response } = attempt(visitor, action);
      const answered = await response;
      expect(answered.status).toBe(status);
      const body = (await answered.json()) as { error: { code: string }; internal?: unknown };
      expect(body.error.code).toBe(code);
      expect(body.internal).toBeUndefined();
      expect(answered.headers.get("Cache-Control")).toBe("no-store");
      expect(getDb).not.toHaveBeenCalled();
    });

    it("lets the triager through to the database", async () => {
      const { getDb, response } = attempt({ access: "granted", persona: findPersona("triager") }, action);
      expect((await response).status).toBe(503);
      expect(getDb).toHaveBeenCalledOnce();
    });
  });

  it.each(["comment", "upvote", "removeUpvote"] as const)(
    "lets the product owner %s",
    async (action) => {
      const { getDb, response } = attempt(
        { access: "granted", persona: findPersona("product_owner") },
        action,
      );
      expect((await response).status).toBe(503);
      expect(getDb).toHaveBeenCalledOnce();
    },
  );

  it("refuses the product owner an escalation, which is a triager's request to them", async () => {
    const { getDb, response } = attempt(
      { access: "granted", persona: findPersona("product_owner") },
      "escalate",
    );
    expect((await response).status).toBe(403);
    expect(getDb).not.toHaveBeenCalled();
  });
});
