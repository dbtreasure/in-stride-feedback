import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createTaggingHandlers } from "./handler";

// Refusals only: none of these may reach a database or start a job. What
// staff can do is covered against real Postgres in tagging.db.test.ts.

const REFERENCE = "ESQ-0123ABCD";
const JOB_ID = "0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e";

function routesFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const startDueJobs = vi.fn();
  const routes = createTaggingHandlers({
    getVisitor: () => visitor,
    getDb,
    startDueJobs,
    logError: vi.fn(),
  });
  const post = (body: unknown) =>
    new Request(`http://localhost/api/inbox/reports/${REFERENCE}/tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const report = { params: Promise.resolve({ reference: REFERENCE }) };
  const every = () => [
    routes.getTagging(new Request(`http://localhost/api/inbox/reports/${REFERENCE}/tagging`), report),
    routes.addTag(post({ tagId: "praise" }), report),
    routes.addTag(post({ label: "Billing dispute" }), report),
    routes.removeTag(post({ tagId: "praise" }), report),
    routes.decideProposal(post({ tagId: "praise", decision: "approve" }), report),
    routes.retryJob(post({}), { params: Promise.resolve({ reference: REFERENCE, jobId: JOB_ID }) }),
  ];
  return { getDb, startDueJobs, every };
}

describe("tagging routes", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuse %s without touching the database or starting a job", async (_, visitor, status, code) => {
    const { getDb, startDueJobs, every } = routesFor(visitor);
    for (const response of await Promise.all(every())) {
      expect(response.status).toBe(status);
      const body = (await response.json()) as { error: { code: string }; tagging?: unknown };
      expect(body.error.code).toBe(code);
      expect(body.tagging).toBeUndefined();
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(getDb).not.toHaveBeenCalled();
    expect(startDueJobs).not.toHaveBeenCalled();
  });

  it.each(["triager", "product_owner"] as const)("let the %s through to the database", async (id) => {
    const { getDb, every } = routesFor({ access: "granted", persona: findPersona(id) });
    // The stand-in database is unconfigured, so getting this far answers 503.
    for (const response of await Promise.all(every())) expect(response.status).toBe(503);
    expect(getDb).toHaveBeenCalledTimes(6);
  });
});
