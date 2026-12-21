import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { findPersona } from "@/lib/access/persona";
import { MissingDatabaseConfigError, type Db } from "@/lib/db/client";
import { createCommentHandler } from "./comment-handler";
import { createReportHandlers } from "./handler";

// Who may use the attorney's report routes. Refusals must not reach a
// database; a grant gets as far as opening it (unconfigured here, so 503).

function routesFor(id: "attorney" | "triager" | "product_owner" | null) {
  const getDb = vi.fn<() => Db>(() => {
    throw new MissingDatabaseConfigError();
  });
  const deps = {
    checkAccess: () => "granted" as const,
    getPersona: () => (id ? findPersona(id) : null),
    getDb,
    logError: vi.fn(),
  };
  const conversationId = randomUUID();
  const json = (url: string, body: unknown) =>
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const reports = createReportHandlers(deps);
  const comment = createCommentHandler(deps);
  return {
    getDb,
    calls: () => [
      reports.POST(
        json("http://localhost/api/reports", {
          submissionKey: randomUUID(),
          rating: "fine",
          conversationId,
        }),
      ),
      reports.GET(new Request(`http://localhost/api/reports?conversationId=${conversationId}`)),
      comment(
        json("http://localhost/api/reports/comment", {
          reference: "ESQ-0123ABCD",
          conversationId,
          comment: "It skipped two files.",
          basis: "own",
        }),
      ),
    ],
  };
}

describe("attorney report routes and demo personas", () => {
  it.each(["triager", "product_owner", null] as const)(
    "refuse the %s persona rating, reading back and commenting, without touching the database",
    async (id) => {
      const { calls, getDb } = routesFor(id);
      for (const response of await Promise.all(calls())) {
        expect(response.status).toBe(403);
        const body = (await response.json()) as { error: { code: string } };
        expect(body.error.code).toBe("forbidden");
      }
      expect(getDb).not.toHaveBeenCalled();
    },
  );

  it("let the attorney persona through to the database", async () => {
    const { calls, getDb } = routesFor("attorney");
    for (const response of await Promise.all(calls())) {
      expect(response.status).toBe(503);
    }
    expect(getDb).toHaveBeenCalledTimes(3);
  });
});
