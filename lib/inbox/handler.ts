import { STAFF_ROLES, refusalFor, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import { listInboxReports } from "./list";

export interface InboxHandlerDeps {
  /** Who is asking: the access gate's decision and the persona, if any. */
  getVisitor: (request: Request) => Visitor;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  logError?: (message: string, error: unknown) => void;
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Builds the In Stride Inbox's data route. Only a triager or a product owner
 * is answered; the role is checked before the database is opened.
 */
export function createInboxHandlers(deps: InboxHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  /** Every report, newest first, each marked with whether it is escalated. */
  async function GET(request: Request): Promise<Response> {
    const refused = refusalFor(deps.getVisitor(request), STAFF_ROLES);
    if (refused) return refused;

    try {
      return json(200, { reports: await listInboxReports(deps.getDb()) });
    } catch (error) {
      logError("[inbox] could not list reports", error);
      return json(503, {
        error: {
          code: "unavailable",
          message: "Reports could not be loaded right now. Please try again.",
        },
      });
    }
  }

  return { GET };
}
