import { STAFF_ROLES, refusalFor, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import { getTriageCard } from "./store";

export interface TriageCardHandlerDeps {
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
 * Builds the triage card's data route. Only a triager or a product owner is
 * answered; the role is checked before the database is opened, so an attorney
 * cannot learn even whether a report exists.
 */
export function createTriageCardHandlers(deps: TriageCardHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  /** One report's triage card. */
  async function GET(
    request: Request,
    context: { params: Promise<{ reference: string }> },
  ): Promise<Response> {
    const refused = refusalFor(deps.getVisitor(request), STAFF_ROLES);
    if (refused) return refused;

    try {
      const { reference } = await context.params;
      const card = await getTriageCard(deps.getDb(), reference);
      if (!card) {
        return json(404, {
          error: { code: "not_found", message: "There is no report with this reference." },
        });
      }
      return json(200, { card });
    } catch (error) {
      logError("[triage] could not load the triage card", error);
      return json(503, {
        error: {
          code: "unavailable",
          message: "The report could not be loaded right now. Please try again.",
        },
      });
    }
  }

  return { GET };
}
