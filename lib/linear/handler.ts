import { linearFieldsSchema } from "./fields";
import { z } from "zod";
import { STAFF_ROLES, refusalFor, type Persona, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import type { LinearDestination } from "./config";
import { MAX_DRAFT_DESCRIPTION_CHARS, MAX_DRAFT_TITLE_CHARS } from "./content";
import { confirmDrafts, prepareDrafts, saveDraftEdits } from "./handoff";
import type { LinearPort, LinearPriority } from "./port";

export interface HandoffHandlerDeps {
  /** Who is asking: the access gate's decision and the persona, if any. */
  getVisitor: (request: Request) => Visitor;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  /** The Linear adapter. Throws when Linear is not configured or providers are refused. */
  getLinear: () => Promise<LinearPort>;
  /** Whether issues can be created from this server at all, without building an adapter. */
  availability: () => "available" | "not_configured" | "refused";
  /** The team and project issues go to, for wording. */
  destination: () => LinearDestination;
  logError?: (message: string, error: unknown) => void;
}

/** At most this many work items in one request. */
const MAX_ITEMS = 50;

const prepareBody = z.object({ items: z.array(z.string().min(1).max(80)).min(1).max(MAX_ITEMS) });

const edit = z.object({
  id: z.uuid(),
  title: z.string().trim().min(1).max(MAX_DRAFT_TITLE_CHARS),
  description: z.string().max(MAX_DRAFT_DESCRIPTION_CHARS),
  priority: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  fields: linearFieldsSchema.optional(),
  plannedLane: z.enum(["backlog", "to_do"]).optional(),
});
const editsBody = z.object({ drafts: z.array(edit).min(1).max(MAX_ITEMS) });

const INVALID_EDITS = `Send drafts, each with its id, a title of 1 to ${MAX_DRAFT_TITLE_CHARS} characters, a description and a priority from 0 to 4.`;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refuse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

/**
 * Both staff roles can hand work to Linear. Check access before parsing a
 * request, opening the database or asking Linear.
 *
 * Only `confirm` writes to Linear. The options endpoint reads team metadata. Preparing and saving drafts stay in In Stride.
 */
export function createHandoffHandlers(deps: HandoffHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  async function asStaff(request: Request, work: (persona: Persona) => Promise<Response>): Promise<Response> {
    const visitor = deps.getVisitor(request);
    const refused = refusalFor(visitor, STAFF_ROLES);
    if (refused || !visitor.persona) {
      return refused ?? refuse(403, "forbidden", "The persona you are acting as may not do this.");
    }
    try {
      return await work(visitor.persona);
    } catch (error) {
      logError("[linear] request failed", error);
      return refuse(503, "unavailable", "The drafts could not be loaded or saved right now. Nothing was sent to Linear.");
    }
  }

  const linearInfo = () => ({ availability: deps.availability(), ...deps.destination() });

  return {
    async options(request: Request): Promise<Response> {
      return asStaff(request, async () => {
        if (deps.availability() !== "available") return refuse(503, "linear_unavailable", "Linear is unavailable.");
        try {
          const linear = await deps.getLinear();
          if (linear.getOptions) return json(200, { options: await linear.getOptions() });
        } catch {
          logError("[linear] could not load team options", new Error("Options unavailable"));
        }
        return refuse(503, "options_unavailable", "Could not load Linear options. Try again.");
      });
    },
    /**
     * The drafts for the given work items, made for any that had none. Body:
     * `{ items: <work item key>[] }`. Saved in In Stride only.
     */
    async prepare(request: Request): Promise<Response> {
      return asStaff(request, async (persona) => {
        const parsed = prepareBody.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return refuse(400, "invalid_request", "Send the work items to draft issues for.");
        const prepared = await prepareDrafts(deps.getDb(), { keys: parsed.data.items, personaId: persona.id });
        return json(200, { ...prepared, linear: linearInfo() });
      });
    },

    /** Saves the wording of drafts. Body: `{ drafts: [{ id, title, description, priority, plannedLane? }] }`. Saved in In Stride only. */
    async save(request: Request): Promise<Response> {
      return asStaff(request, async (persona) => {
        const parsed = editsBody.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return refuse(400, "invalid_request", INVALID_EDITS);
        const drafts = await saveDraftEdits(deps.getDb(), {
          edits: parsed.data.drafts.map((draft) => ({ ...draft, priority: draft.priority as LinearPriority })),
          personaId: persona.id,
        });
        return json(200, { drafts });
      });
    },

    /**
     * Confirm and create: each draft is saved as sent, then becomes one Linear
     * issue. Same body as `save`. Answers 200 with every draft as it now
     * stands, linked or failed, so a partial result is never hidden.
     */
    async confirm(request: Request): Promise<Response> {
      return asStaff(request, async (persona) => {
        const parsed = editsBody.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return refuse(400, "invalid_request", INVALID_EDITS);
        let linear: LinearPort;
        try {
          linear = await deps.getLinear();
        } catch (error) {
          // Fails closed: without complete settings nothing is attempted.
          logError("[linear] not available", error);
          return refuse(
            503,
            "linear_unavailable",
            "Linear is not set up on this server, so no issue was created. Your drafts are unchanged.",
          );
        }
        const drafts = await confirmDrafts(deps.getDb(), linear, {
          edits: parsed.data.drafts.map((draft) => ({ ...draft, priority: draft.priority as LinearPriority })),
          personaId: persona.id,
          logError,
        });
        return json(200, { drafts });
      });
    },
  };
}
