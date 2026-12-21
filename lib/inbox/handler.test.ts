import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createInboxHandlers } from "./handler";

// Refusals only: none of these may reach a database. What staff are shown is
// covered against real Postgres in lib/reports/attribution.db.test.ts.

function inboxFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const { GET } = createInboxHandlers({ getVisitor: () => visitor, getDb, logError: vi.fn() });
  return { getDb, response: GET(new Request("http://localhost/api/inbox/reports")) };
}

describe("In Stride Inbox reports route", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuses %s without touching the database", async (_, visitor, status, code) => {
    const { getDb, response } = inboxFor(visitor);
    const refused = await response;
    expect(refused.status).toBe(status);
    const body = (await refused.json()) as { error: { code: string }; reports?: unknown };
    expect(body.error.code).toBe(code);
    expect(body.reports).toBeUndefined();
    expect(refused.headers.get("Cache-Control")).toBe("no-store");
    expect(getDb).not.toHaveBeenCalled();
  });

  it.each(["triager", "product_owner"] as const)(
    "lets the %s through to the database",
    async (id) => {
      const { getDb, response } = inboxFor({ access: "granted", persona: findPersona(id) });
      // The stand-in database is unconfigured, so getting this far answers 503.
      expect((await response).status).toBe(503);
      expect(getDb).toHaveBeenCalledOnce();
    },
  );
});
