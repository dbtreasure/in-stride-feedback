import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createChangesHandlers } from "./changes-handler";

// Refusals only: none of these may reach a database. What staff are answered
// is covered against real Postgres in rows.db.test.ts.

function changesFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const startDueJobs = vi.fn();
  const { GET } = createChangesHandlers({ getVisitor: () => visitor, getDb, startDueJobs, logError: vi.fn() });
  return {
    getDb,
    startDueJobs,
    response: GET(new Request("http://localhost/api/inbox/reports/ESQ-0123ABCD/changes"), {
      params: Promise.resolve({ reference: "ESQ-0123ABCD" }),
    }),
  };
}

describe("report changes route", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuses %s without touching the database or starting jobs", async (_, visitor, status, code) => {
    const { getDb, startDueJobs, response } = changesFor(visitor);
    const refused = await response;
    expect(refused.status).toBe(status);
    const body = (await refused.json()) as { error: { code: string }; token?: unknown };
    expect(body.error.code).toBe(code);
    expect(body.token).toBeUndefined();
    expect(refused.headers.get("Cache-Control")).toBe("no-store");
    expect(getDb).not.toHaveBeenCalled();
    expect(startDueJobs).not.toHaveBeenCalled();
  });

  it.each(["triager", "product_owner"] as const)("lets the %s through to the database", async (id) => {
    const { getDb, response } = changesFor({ access: "granted", persona: findPersona(id) });
    // The stand-in database is unconfigured, so getting this far answers 503.
    expect((await response).status).toBe(503);
    expect(getDb).toHaveBeenCalledOnce();
  });
});
