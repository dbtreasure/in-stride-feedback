import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AccessDecision } from "@/lib/access/gate";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createCommentHandler } from "./comment-handler";
import { COMMENT_MAX_CHARS } from "./comment-rules";
import { MAX_COMMENT_CHARS } from "@/lib/db/schema";

// Refusals and validation only: none of these may reach a database. Saving
// is covered against real Postgres in comment-handler.db.test.ts.

function setup(access: AccessDecision = "granted") {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const logError = vi.fn();
  const POST = createCommentHandler({ checkAccess: () => access, getDb, logError });
  return { POST, getDb, logError };
}

function post(body: unknown): Request {
  return new Request("http://localhost/api/reports/comment", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function codeOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

const valid = () => ({
  reference: "ESQ-0123ABCD",
  conversationId: randomUUID(),
  comment: "It skipped two files.",
  basis: "own",
});

describe("comment handler", () => {
  it.each([
    ["denied", 401, "unauthorized"],
    ["locked", 503, "access_locked"],
  ] as const)(
    "refuses a %s caller before touching the database",
    async (access, status, code) => {
      const { POST, getDb } = setup(access);
      const response = await POST(post(valid()));
      expect(response.status).toBe(status);
      expect(await codeOf(response)).toBe(code);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(getDb).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["not JSON", "nope"],
    ["no reference", { ...valid(), reference: undefined }],
    ["no conversation", { ...valid(), conversationId: undefined }],
    ["a malformed conversation", { ...valid(), conversationId: "abc" }],
    ["no comment", { ...valid(), comment: undefined }],
    ["an empty comment", { ...valid(), comment: "  \n " }],
    ["an oversized comment", { ...valid(), comment: "x".repeat(4001) }],
    ["an unknown basis", { ...valid(), basis: "accepted" }],
  ])("rejects a comment with %s without touching the database", async (_, body) => {
    const { POST, getDb } = setup();
    const response = await POST(post(body));
    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe("invalid_request");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("says so plainly when the database is not configured", async () => {
    const { POST, logError } = setup();
    const response = await POST(post(valid()));
    expect(response.status).toBe(503);
    expect(await codeOf(response)).toBe("missing_config");
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it("gives the browser the same length limit the database enforces", () => {
    expect(COMMENT_MAX_CHARS).toBe(MAX_COMMENT_CHARS);
    expect(COMMENT_MAX_CHARS).toBe(4000);
  });
});
