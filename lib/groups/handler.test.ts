import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createGroupHandlers } from "./handler";

// Refusals only: none of these may reach a database or start a job. What
// staff can do is covered against real Postgres in grouping.db.test.ts.

const REFERENCE = "ESQ-0123ABCD";
const GROUP_ID = "0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e";

function routesFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const startDueJobs = vi.fn();
  const routes = createGroupHandlers({
    getVisitor: () => visitor,
    getDb,
    startDueJobs,
    logError: vi.fn(),
  });
  const request = (path: string, body?: unknown) =>
    new Request(`http://localhost/api/inbox/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const report = { params: Promise.resolve({ reference: REFERENCE }) };
  const active = () => [
    routes.getReview(request("groups")),
    routes.getGrouping(request(`reports/${REFERENCE}/grouping`), report),
    routes.retryJob(request(`reports/${REFERENCE}/grouping/retry`, {}), report),
  ];
  const retired = () => [
    routes.approve(request(`groups/${GROUP_ID}/approval`, { excluded: [REFERENCE] })),
    routes.place(request(`reports/${REFERENCE}/grouping`, { newGroupTitle: "Singleton" })),
  ];
  return { getDb, startDueJobs, active, retired, every: () => [...active(), ...retired()] };
}

describe("feedback group routes", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuse %s without touching the database or starting a job", async (_, visitor, status, code) => {
    const { getDb, startDueJobs, every } = routesFor(visitor);
    for (const response of await Promise.all(every())) {
      expect(response.status).toBe(status);
      const body = (await response.json()) as Record<string, unknown> & { error: { code: string } };
      expect(body.error.code).toBe(code);
      expect(body.review).toBeUndefined();
      expect(body.grouping).toBeUndefined();
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(getDb).not.toHaveBeenCalled();
    expect(startDueJobs).not.toHaveBeenCalled();
  });

  it.each(["triager", "product_owner"] as const)("retire legacy changes for the %s before any work", async (id) => {
    const { getDb, startDueJobs, retired } = routesFor({ access: "granted", persona: findPersona(id) });
    for (const response of await Promise.all(retired())) {
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({ error: { code: "gone" } });
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(getDb).not.toHaveBeenCalled();
    expect(startDueJobs).not.toHaveBeenCalled();
  });

  it.each(["triager", "product_owner"] as const)("let the %s read and retry", async (id) => {
    const { getDb, startDueJobs, active } = routesFor({ access: "granted", persona: findPersona(id) });
    // The stand-in database is unconfigured, so getting this far answers 503.
    for (const response of await Promise.all(active())) expect(response.status).toBe(503);
    expect(getDb).toHaveBeenCalledTimes(3);
    expect(startDueJobs).not.toHaveBeenCalled();
  });
});
