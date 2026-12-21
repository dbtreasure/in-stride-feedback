import { z } from "zod";
import { STAFF_ROLES, refusalFor, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import { retryJob } from "@/lib/jobs/runner";
import {
  MAX_GROUP_TITLE_CHARS,
  approveGroup,
  getCardGrouping,
  getGroupReview,
  placeReport,
  type HandPlacement,
} from "./store";

export interface GroupHandlerDeps {
  /** Who is asking: the access gate's decision and the persona, if any. */
  getVisitor: (request: Request) => Visitor;
  /** Throws when the database is not configured. */
  getDb: () => Db;
  /**
   * Starts the background jobs that are due, after the response is sent.
   * Using the Inbox is what moves waiting jobs along (docs/adr/0002).
   */
  startDueJobs?: () => void;
  logError?: (message: string, error: unknown) => void;
}

type GroupContext = { params: Promise<{ groupId: string }> };
type ReportContext = { params: Promise<{ reference: string }> };

/** The references a triager holds back when approving a group. */
const approvalBody = z.object({
  excluded: z.array(z.string().max(40)).max(500).default([]),
});

const placementBody = z.union([
  z.object({ groupId: z.string().max(60) }).transform(
    ({ groupId }): HandPlacement => ({ kind: "group", groupId }),
  ),
  z.object({ newGroupTitle: z.string().trim().min(1).max(MAX_GROUP_TITLE_CHARS) }).transform(
    ({ newGroupTitle }): HandPlacement => ({ kind: "new_group", title: newGroupTitle }),
  ),
  z.object({ standAlone: z.literal(true) }).transform((): HandPlacement => ({ kind: "stand_alone" })),
]);

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refuse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

const NO_REPORT = () => refuse(404, "not_found", "There is no report with this reference.");
const NO_GROUP = () => refuse(404, "not_found", "There is no feedback group with this id.");

/**
 * Builds the routes behind feedback groups: the group review, approving a
 * group with some reports held back, and placing one report by hand. Only a
 * triager or a product owner is answered; the role is checked before the
 * request is read or the database opened, so an attorney learns nothing here.
 *
 * The acting persona is always the visitor's own.
 */
export function createGroupHandlers(deps: GroupHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  async function asStaff(
    request: Request,
    work: (db: Db, personaId: string) => Promise<Response>,
  ): Promise<Response> {
    const visitor = deps.getVisitor(request);
    const refused = refusalFor(visitor, STAFF_ROLES);
    if (refused || !visitor.persona) {
      return refused ?? refuse(403, "forbidden", "The persona you are acting as may not do this.");
    }
    try {
      const response = await work(deps.getDb(), visitor.persona.id);
      if (response.ok) deps.startDueJobs?.();
      return response;
    } catch (error) {
      logError("[groups] request failed", error);
      return refuse(
        503,
        "unavailable",
        "Feedback groups could not be loaded or changed right now. Please try again.",
      );
    }
  }

  async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T | null> {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    return parsed.success ? parsed.data : null;
  }

  async function grouping(db: Db, reference: string): Promise<Response> {
    const section = await getCardGrouping(db, reference);
    return section ? json(200, { grouping: section }) : NO_REPORT();
  }

  return {
    /** The group review: every group with its original reports, and reports standing alone. */
    async getReview(request: Request): Promise<Response> {
      return asStaff(request, async (db) => json(200, { review: await getGroupReview(db) }));
    },

    /**
     * Approves one group. Body: `{ excluded: [reference, ...] }`, the reports
     * held back. Answers with the review as it now stands.
     */
    async approve(request: Request, context: GroupContext): Promise<Response> {
      return asStaff(request, async (db, personaId) => {
        const input = await body(request, approvalBody);
        if (!input) {
          return refuse(400, "invalid_request", "Send the references to hold back, as a list.");
        }
        const { groupId } = await context.params;
        const result = await approveGroup(db, { groupId, excluded: input.excluded, personaId });
        if (result.status === "not_found") return NO_GROUP();
        return json(200, { review: await getGroupReview(db) });
      });
    },

    /** One report's grouping: what staff decided, AI's proposal, and the job's state. */
    async getGrouping(request: Request, context: ReportContext): Promise<Response> {
      const { reference } = await context.params;
      return asStaff(request, (db) => grouping(db, reference));
    },

    /**
     * Places one report by hand. Body: `{ groupId }`, `{ newGroupTitle }` or
     * `{ standAlone: true }`. Answers with the report's grouping.
     */
    async place(request: Request, context: ReportContext): Promise<Response> {
      return asStaff(request, async (db, personaId) => {
        const placement = await body(request, placementBody);
        if (!placement) {
          return refuse(
            400,
            "invalid_request",
            "Send a group id, a new group's title, or standAlone: true.",
          );
        }
        const { reference } = await context.params;
        const result = await placeReport(db, { reference, placement, personaId });
        switch (result.status) {
          case "not_found":
            return NO_REPORT();
          case "unknown_group":
            return refuse(400, "unknown_group", "There is no feedback group with that id.");
          case "invalid_title":
            return refuse(400, "invalid_request", "A new group needs a title.");
          case "ok":
            return grouping(db, reference);
        }
      });
    },

    /** Retries the report's group proposal job if it has failed. */
    async retryJob(request: Request, context: ReportContext): Promise<Response> {
      return asStaff(request, async (db) => {
        const { reference } = await context.params;
        const section = await getCardGrouping(db, reference);
        if (!section) return NO_REPORT();
        const retried = section.job ? await retryJob(db, section.job.id) : null;
        if (!retried) return refuse(409, "not_failed", "Only a failed job can be retried.");
        return grouping(db, reference);
      });
    },
  };
}
