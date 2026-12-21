import { z } from "zod";
import { STAFF_ROLES, refusalFor, type Persona, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import type { PersonaRole } from "@/lib/db/schema";
import { discardDraftPlacements, listWorkItems, placeWorkItem } from "./store";
import { OWNER_LANES, type BoardViewer } from "./view";

export interface KanbanHandlerDeps {
  /** Who is asking: the access gate's decision and the persona, if any. */
  getVisitor: (request: Request) => Visitor;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  logError?: (message: string, error: unknown) => void;
}

/** Only the product owner places work items. */
const OWNER_ONLY: readonly PersonaRole[] = ["product_owner"];

const placementBody = z.object({
  item: z.string().min(1).max(80),
  lane: z.enum(OWNER_LANES),
});

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refuse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

/** The board is read as the role the visitor acts in: only the product owner is shown drafts. */
export function viewerFor(persona: Persona): BoardViewer {
  return persona.role === "product_owner" ? "product_owner" : "triager";
}

/**
 * Builds the routes behind the Kanban. The board is answered to a triager or
 * a product owner, each as their role sees it; placing work items is the
 * product owner's alone. The role is checked before the request is read or
 * the database opened, so an attorney learns nothing here and a triager's
 * write changes nothing.
 */
export function createKanbanHandlers(deps: KanbanHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  async function as(
    roles: readonly PersonaRole[],
    request: Request,
    work: (persona: Persona) => Promise<Response>,
  ): Promise<Response> {
    const visitor = deps.getVisitor(request);
    const refused = refusalFor(visitor, roles);
    if (refused || !visitor.persona) {
      return refused ?? refuse(403, "forbidden", "The persona you are acting as may not do this.");
    }
    try {
      return await work(visitor.persona);
    } catch (error) {
      logError("[kanban] request failed", error);
      return refuse(503, "unavailable", "The board could not be loaded or changed right now. Please try again.");
    }
  }

  const board = async (persona: Persona) =>
    json(200, { items: await listWorkItems(deps.getDb(), viewerFor(persona)) });

  return {
    /** Every work item as the visitor's role sees it. */
    async getBoard(request: Request): Promise<Response> {
      return as(STAFF_ROLES, request, board);
    },

    /**
     * Places one work item. Body: `{ item: <work item key>, lane }`, the lane
     * one of needs_decision, not_now, backlog, to_do. Answers with the board.
     */
    async place(request: Request): Promise<Response> {
      return as(OWNER_ONLY, request, async (persona) => {
        const parsed = placementBody.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return refuse(
            400,
            "invalid_request",
            "Send a work item and one of: needs_decision, not_now, backlog, to_do.",
          );
        }
        const result = await placeWorkItem(deps.getDb(), {
          key: parsed.data.item,
          lane: parsed.data.lane,
          personaId: persona.id,
        });
        if (result.status === "not_found") {
          return refuse(404, "not_found", "There is no work item with this key.");
        }
        if (result.status === "locked") {
          return refuse(409, "locked", "This work item follows its delivery status and cannot be moved here.");
        }
        return board(persona);
      });
    },

    /** Drops every draft placement. Answers with the board. */
    async discardDrafts(request: Request): Promise<Response> {
      return as(OWNER_ONLY, request, async (persona) => {
        await discardDraftPlacements(deps.getDb());
        return board(persona);
      });
    },
  };
}
