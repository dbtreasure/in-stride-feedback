import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createTriageCardHandlers } from "./handler";

// Refusals only: none of these may reach a database. What staff are shown is
// covered against real Postgres in store.db.test.ts.

function cardFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const { GET } = createTriageCardHandlers({ getVisitor: () => visitor, getDb, logError: vi.fn() });
  return {
    getDb,
    response: GET(new Request("http://localhost/api/inbox/reports/ESQ-0123ABCD"), {
      params: Promise.resolve({ reference: "ESQ-0123ABCD" }),
    }),
  };
}

describe("triage card route", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuses %s without touching the database", async (_, visitor, status, code) => {
    const { getDb, response } = cardFor(visitor);
    const refused = await response;
    expect(refused.status).toBe(status);
    const body = (await refused.json()) as { error: { code: string }; card?: unknown };
    expect(body.error.code).toBe(code);
    expect(body.card).toBeUndefined();
    expect(refused.headers.get("Cache-Control")).toBe("no-store");
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each(["triager", "product_owner"] as const)(
    "lets the %s through to the database",
    async (id) => {
      const { getDb, response } = cardFor({ access: "granted", persona: findPersona(id) });
      // The stand-in database is unconfigured, so getting this far answers 503.
      expect((await response).status).toBe(503);
      expect(getDb).toHaveBeenCalledOnce();
    },
  );
});
