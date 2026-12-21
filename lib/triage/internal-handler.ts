import { z } from "zod";
import { STAFF_ROLES, refusalFor, type Persona, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import type { PersonaRole } from "@/lib/db/schema";
import {
  addInternalComment,
  addInternalUpvote,
  escalate,
  removeInternalUpvote,
  type EscalateResult,
} from "./internal";
import {
  ESCALATING_ROLES,
  MAX_ESCALATION_REASON_CHARS,
  MAX_INTERNAL_COMMENT_CHARS,
} from "./internal-rules";

export interface InternalHandlerDeps {
  /** Who is asking: the access gate's decision and the persona, if any. */
  getVisitor: (request: Request) => Visitor;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  logError?: (message: string, error: unknown) => void;
}

type CardContext = { params: Promise<{ reference: string }> };

const commentBody = z.object({
  body: z.string().trim().min(1).max(MAX_INTERNAL_COMMENT_CHARS),
});
const escalationBody = z.object({
  reason: z.string().trim().min(1).max(MAX_ESCALATION_REASON_CHARS),
});

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function error(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

const INVALID = Symbol("invalid");

async function parse<T>(request: Request, schema: z.ZodType<T>): Promise<T | typeof INVALID> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return INVALID;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : INVALID;
}

/**
 * Builds the routes that change a triage card's internal material: internal
 * comments, internal upvotes and escalation. Each answers with the card's
 * internal material as it now stands.
 *
 * Only staff are answered, and the role is checked before the request is read
 * or the database opened, so an attorney learns nothing here, not even
 * whether a report exists. The acting persona is always the visitor's own:
 * nobody comments, upvotes or escalates as somebody else.
 */
export function createInternalHandlers(deps: InternalHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  async function guarded(
    request: Request,
    context: CardContext,
    roles: readonly PersonaRole[],
    act: (persona: Persona, reference: string) => Promise<Response>,
  ): Promise<Response> {
    const visitor = deps.getVisitor(request);
    const refused = refusalFor(visitor, roles);
    if (refused) return refused;
    // refusalFor answers null only for a visitor acting as a persona.
    const persona = visitor.persona as Persona;
    try {
      const { reference } = await context.params;
      return await act(persona, reference);
    } catch (cause) {
      logError("[triage] could not save internal material", cause);
      return error(503, "unavailable", "That could not be saved right now. Please try again.");
    }
  }

  function answer(result: EscalateResult, created: number): Response {
    if (result.status === "not_found") {
      return error(404, "not_found", "There is no report with this reference.");
    }
    if (result.status === "already_escalated") {
      return error(409, "already_escalated", "This report has already been escalated.");
    }
    return json(created, { internal: result.internal });
  }

  /** Adds an internal comment to the card's thread. */
  function comment(request: Request, context: CardContext): Promise<Response> {
    return guarded(request, context, STAFF_ROLES, async (persona, reference) => {
      const input = await parse(request, commentBody);
      if (input === INVALID) {
        return error(
          400,
          "invalid_request",
          `Write an internal comment of up to ${MAX_INTERNAL_COMMENT_CHARS} characters.`,
        );
      }
      return answer(
        await addInternalComment(deps.getDb(), { reference, personaId: persona.id, body: input.body }),
        201,
      );
    });
  }

  /** Adds the acting persona's internal upvote. */
  function upvote(request: Request, context: CardContext): Promise<Response> {
    return guarded(request, context, STAFF_ROLES, async (persona, reference) =>
      answer(await addInternalUpvote(deps.getDb(), { reference, personaId: persona.id }), 200),
    );
  }

  /** Takes the acting persona's internal upvote back. */
  function removeUpvote(request: Request, context: CardContext): Promise<Response> {
    return guarded(request, context, STAFF_ROLES, async (persona, reference) =>
      answer(await removeInternalUpvote(deps.getDb(), { reference, personaId: persona.id }), 200),
    );
  }

  /** Records a triager's escalation, with its reason. */
  function escalateCard(request: Request, context: CardContext): Promise<Response> {
    return guarded(request, context, ESCALATING_ROLES, async (persona, reference) => {
      const input = await parse(request, escalationBody);
      if (input === INVALID) {
        return error(
          400,
          "invalid_request",
          `Give a reason of up to ${MAX_ESCALATION_REASON_CHARS} characters.`,
        );
      }
      return answer(
        await escalate(deps.getDb(), { reference, personaId: persona.id, reason: input.reason }),
        201,
      );
    });
  }

  return { comment, upvote, removeUpvote, escalate: escalateCard };
}
