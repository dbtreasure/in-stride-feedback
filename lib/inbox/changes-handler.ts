import { STAFF_ROLES, refusalFor, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import { getChangeToken } from "./rows";

export interface ChangesHandlerDeps {
  /** Who is asking: the access gate's decision and the persona, if any. */
  getVisitor: (request: Request) => Visitor;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  /** Looking at an open card is using the Inbox: jobs that are due start after the response. */
  startDueJobs?: () => void;
  logError?: (message: string, error: unknown) => void;
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Builds the route an open triage card asks, now and then, whether its
 * report has changed. Only a triager or a product owner is answered; the
 * role is checked before the database is opened, so an attorney cannot learn
 * even whether a report exists. The answer is an opaque token.
 */
export function createChangesHandlers(deps: ChangesHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  async function GET(
    request: Request,
    context: { params: Promise<{ reference: string }> },
  ): Promise<Response> {
    const refused = refusalFor(deps.getVisitor(request), STAFF_ROLES);
    if (refused) return refused;

    try {
      const { reference } = await context.params;
      const token = await getChangeToken(deps.getDb(), reference);
      if (token === null) {
        return json(404, {
          error: { code: "not_found", message: "There is no report with this reference." },
        });
      }
      deps.startDueJobs?.();
      return json(200, { token });
    } catch (error) {
      logError("[inbox] could not read the report's change token", error);
      return json(503, {
        error: { code: "unavailable", message: "The report could not be checked right now." },
      });
    }
  }

  return { GET };
}
