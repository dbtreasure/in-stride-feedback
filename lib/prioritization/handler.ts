import { z } from "zod";
import { refusalFor } from "@/lib/access/persona";
import type { PersonaRole } from "@/lib/db/schema";
import type { KanbanHandlerDeps } from "@/lib/kanban/handler";
import { listWorkItems } from "@/lib/kanban/store";
import { PROFILES, PROPOSED_LANES } from "./profiles";
import { saveChanges } from "./store";

/** Only the product owner applies a prioritization profile or saves placements. */
const OWNER_ONLY: readonly PersonaRole[] = ["product_owner"];

const changesBody = z.object({
  profile: z.enum(PROFILES).nullable(),
  expected: z
    .array(z.object({ item: z.string().min(1).max(80), lane: z.enum(PROPOSED_LANES) }))
    .max(500),
});

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refuse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

/**
 * Builds the route behind Review changes. A preview needs no route: it is
 * worked out from the board the product owner was already given, and saves
 * nothing. Saving is the product owner's alone, and the role is checked before
 * the request is read or the database opened, so a triager's request changes
 * nothing and an attorney learns nothing.
 */
export function createPrioritizationHandlers(deps: KanbanHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  return {
    /**
     * Saves the pending changes. Body: `{ profile, expected }`: the previewed
     * profile (reach, revenue or null for none) and the placements the owner
     * reviewed, in the profile's order, each `{ item: <work item key>, lane }`
     * with lane to_do or backlog. The owner's draft placements are confirmed
     * with them. Answers with the board and how many changes were saved; 409
     * when the board no longer gives the reviewed placements.
     */
    async saveChanges(request: Request): Promise<Response> {
      const visitor = deps.getVisitor(request);
      const refused = refusalFor(visitor, OWNER_ONLY);
      if (refused || !visitor.persona) {
        return refused ?? refuse(403, "forbidden", "The persona you are acting as may not do this.");
      }
      try {
        const parsed = changesBody.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return refuse(
            400,
            "invalid_request",
            "Send a profile (reach, revenue or null) and the placements you reviewed.",
          );
        }
        const db = deps.getDb();
        const result = await saveChanges(db, { ...parsed.data, personaId: visitor.persona.id });
        if (result.status === "stale") {
          return refuse(
            409,
            "stale",
            "The board changed since you reviewed it. Nothing was saved. Review the changes again.",
          );
        }
        return json(200, { saved: result.saved, items: await listWorkItems(db, "product_owner") });
      } catch (error) {
        logError("[prioritization] request failed", error);
        return refuse(503, "unavailable", "The changes could not be saved right now. Please try again.");
      }
    },
  };
}
