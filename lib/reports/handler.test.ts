import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AccessDecision } from "@/lib/access/gate";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createReportHandlers } from "./handler";

// Refusals and validation only: none of these may reach a database. Saving
// and reading are covered against real Postgres in handler.db.test.ts.

function setup(access: AccessDecision = "granted") {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const logError = vi.fn();
  const handlers = createReportHandlers({
    checkAccess: () => access,
    getDb,
    logError,
  });
  return { ...handlers, getDb, logError };
}

function post(body: unknown): Request {
  return new Request("http://localhost/api/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function get(conversationId?: string): Request {
  const query = conversationId ? `?conversationId=${conversationId}` : "";
  return new Request(`http://localhost/api/reports${query}`);
}

async function codeOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

const valid = () => ({
  submissionKey: randomUUID(),
  rating: "fine",
  conversationId: randomUUID(),
});

describe("report handlers", () => {
  it.each([
    ["denied", 401, "unauthorized"],
    ["locked", 503, "access_locked"],
  ] as const)(
    "refuse a %s caller before touching the database",
    async (access, status, code) => {
      const { GET, POST, getDb } = setup(access);
      for (const response of [
        await POST(post(valid())),
        await GET(get(randomUUID())),
      ]) {
        expect(response.status).toBe(status);
        expect(await codeOf(response)).toBe(code);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
      }
      expect(getDb).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["not JSON", "nope"],
    ["no rating", { ...valid(), rating: undefined }],
    ["an unknown rating", { ...valid(), rating: "excellent" }],
    ["no submission key", { ...valid(), submissionKey: undefined }],
    ["no conversation", { ...valid(), conversationId: undefined }],
    ["a malformed conversation", { ...valid(), conversationId: "abc" }],
  ])("reject a rating with %s without touching the database", async (_, body) => {
    const { POST, getDb } = setup();
    const response = await POST(post(body));
    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe("invalid_request");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("reject a read without a valid conversation", async () => {
    const { GET, getDb } = setup();
    for (const request of [get(), get("abc")]) {
      const response = await GET(request);
      expect(response.status).toBe(400);
    }
    expect(getDb).not.toHaveBeenCalled();
  });

  it("say so plainly when the database is not configured", async () => {
    const { POST, GET, logError } = setup();
    for (const response of [
      await POST(post(valid())),
      await GET(get(randomUUID())),
    ]) {
      expect(response.status).toBe(503);
      expect(await codeOf(response)).toBe("missing_config");
    }
    expect(logError).toHaveBeenCalledTimes(2);
  });
});
