import { describe, expect, it, vi } from "vitest";
import { findPersona, type Visitor } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { getLinearConfig, getLinearDestination, missingLinearSettings } from "./config";
import { createHandoffHandlers } from "./handler";
import type { LinearPort } from "./port";
import { getLinear, linearAvailability, MissingLinearConfigError } from "./providers";

// Refusals only: none of these may reach a database or Linear. What staff
// requests do is covered against real Postgres in
// handoff.db.test.ts and handler.db.test.ts.

const DRAFT = { id: "0b8f5c0e-3f0a-4c58-9a44-7d0a3c1f2b6e", title: "A title", description: "", priority: 0 };

function routesFor(visitor: Visitor) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const getLinear = vi.fn<() => Promise<LinearPort>>(async () => {
    throw new Error("Linear must not be asked");
  });
  const routes = createHandoffHandlers({
    getVisitor: () => visitor,
    getDb,
    getLinear,
    availability: () => "available",
    destination: () => ({ teamName: "Core", projectName: "in-stride-feedback" }),
    logError: vi.fn(),
  });
  const request = (method: string, body: unknown) =>
    new Request("http://localhost/api/kanban/handoff", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    getDb,
    getLinear,
    routes,
    request,
    all: () => [
      routes.options(new Request("http://localhost/api/kanban/handoff/options")),
      routes.prepare(request("POST", { items: ["report:ESQ-0123ABCD"] })),
      routes.save(request("PUT", { drafts: [DRAFT] })),
      routes.confirm(request("POST", { drafts: [DRAFT] })),
    ],
  };
}

async function expectRefused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error: { code: string }; drafts?: unknown };
  expect(body.error.code).toBe(code);
  expect(body.drafts).toBeUndefined();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
}

describe("Linear handoff routes", () => {
  it.each<[string, Visitor, number, string]>([
    ["the attorney", { access: "granted", persona: findPersona("attorney") }, 403, "forbidden"],
    ["a visitor with no persona", { access: "granted", persona: null }, 403, "forbidden"],
    ["a visitor without the access code", { access: "denied", persona: null }, 401, "unauthorized"],
    ["anyone while the app is locked", { access: "locked", persona: null }, 503, "access_locked"],
  ])("refuse %s every route, without touching the database or Linear", async (_, visitor, status, code) => {
    const { getDb, getLinear, all } = routesFor(visitor);
    for (const response of await Promise.all(all())) await expectRefused(response, status, code);
    expect(getDb).not.toHaveBeenCalled();
    expect(getLinear).not.toHaveBeenCalled();
  });

  it.each(["triager", "product_owner"])("validates drafts for %s before the database or Linear", async (role) => {
    const { getDb, getLinear, routes, request } = routesFor({ access: "granted", persona: findPersona(role) });
    const bad = [
      { drafts: [{ ...DRAFT, title: "   " }] },
      { drafts: [{ ...DRAFT, priority: 5 }] },
      ...[
        { noProject: true, projectMilestoneId: DRAFT.id },
        { relation: "blocks" }, { relatedId: DRAFT.id },
        { dueDate: "2026-02-30" }, { estimate: -1 }, { teamId: DRAFT.id },
        { subscriberIds: [DRAFT.id, DRAFT.id] }, { labelIds: ["not-an-id"] },
      ].map((fields) => ({ drafts: [{ ...DRAFT, fields }] })),
      { drafts: [{ ...DRAFT, id: "not-an-id" }] },
      { drafts: [{ ...DRAFT, plannedLane: "in_progress" }] },
      { drafts: [] },
      "x",
    ];
    for (const body of bad) {
      await expectRefused(await routes.save(request("PUT", body)), 400, "invalid_request");
      await expectRefused(await routes.confirm(request("POST", body)), 400, "invalid_request");
    }
    await expectRefused(await routes.prepare(request("POST", { items: [] })), 400, "invalid_request");
    expect(getDb).not.toHaveBeenCalled();
    expect(getLinear).not.toHaveBeenCalled();
  });

  it("fail closed when Linear is not set up: confirming creates nothing and does not open the database", async () => {
    const { getDb, routes, request } = routesFor({ access: "granted", persona: findPersona("product_owner") });
    await expectRefused(await routes.confirm(request("POST", { drafts: [DRAFT] })), 503, "linear_unavailable");
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("Linear settings", () => {
  const TEAM = "11111111-1111-4111-8111-111111111111";
  const PROJECT = "22222222-2222-4222-8222-222222222222";
  const complete = { LINEAR_API_KEY: "placeholder-not-a-key", LINEAR_TEAM_ID: TEAM, LINEAR_PROJECT_ID: PROJECT };

  it("need the credential, the team and the project, and name what is missing without any value", async () => {
    expect(getLinearConfig(complete)).toMatchObject({ teamId: TEAM, projectId: PROJECT, teamName: "Core", projectName: "in-stride-feedback" });
    expect(missingLinearSettings({})).toEqual(["LINEAR_API_KEY", "LINEAR_TEAM_ID", "LINEAR_PROJECT_ID"]);
    for (const env of [
      { ...complete, LINEAR_API_KEY: " " },
      { ...complete, LINEAR_TEAM_ID: "Core" },
      { ...complete, LINEAR_PROJECT_ID: undefined },
    ]) {
      expect(getLinearConfig(env)).toBeNull();
      expect(linearAvailability(env)).toBe("not_configured");
      await expect(getLinear(env)).rejects.toBeInstanceOf(MissingLinearConfigError);
    }
    await expect(getLinear({ ...complete, LINEAR_TEAM_ID: "Core" })).rejects.toThrow(/LINEAR_TEAM_ID/);
    await expect(getLinear({ ...complete, LINEAR_TEAM_ID: "Core" })).rejects.not.toThrow(/placeholder-not-a-key/);
    expect(linearAvailability(complete)).toBe("available");
  });

  it("word the destination from configuration, with the agreed team and project by default", () => {
    expect(getLinearDestination({})).toEqual({ teamName: "Core", projectName: "in-stride-feedback" });
    expect(getLinearDestination({ LINEAR_TEAM_NAME: "Platform", LINEAR_PROJECT_NAME: "<script>" })).toEqual({
      teamName: "Platform",
      projectName: "in-stride-feedback",
    });
  });

  it("use the fake only in fake provider mode, and neither adapter where fake mode is refused", async () => {
    const local = "postgres://u:p@127.0.0.1/db";
    const { fakeLinear } = await import("./fake-linear");
    expect(await getLinear({ PROVIDER_MODE: "fake", DATABASE_URL: local })).toBe(fakeLinear);
    expect(linearAvailability({ PROVIDER_MODE: "fake", DATABASE_URL: local })).toBe("available");
    for (const env of [
      { ...complete, PROVIDER_MODE: "fake", DATABASE_URL: local, VERCEL: "1" },
      { ...complete, PROVIDER_MODE: "fake", DATABASE_URL: "postgres://u:p@db.example.com/db" },
    ]) {
      expect(linearAvailability(env)).toBe("refused");
      await expect(getLinear(env)).rejects.toThrow(/PROVIDER_MODE/);
    }
  });
});
