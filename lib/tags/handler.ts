import { STAFF_ROLES, refusalFor, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import { retryJob } from "@/lib/jobs/runner";
import { normalizeTagLabel } from "./label";
import {
  addReportTag,
  addReportTagByLabel,
  decideTagProposal,
  getCardTagging,
  removeReportTag,
  type TagChangeResult,
} from "./store";

export interface TaggingHandlerDeps {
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

type ReportContext = { params: Promise<{ reference: string }> };
type JobContext = { params: Promise<{ reference: string; jobId: string }> };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refuse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

const NO_REPORT = () => refuse(404, "not_found", "There is no report with this reference.");

/**
 * Builds the routes behind the tagging section of a triage card: reading it,
 * deciding AI proposals, adding and removing tags by hand, and retrying a
 * failed job. Only a triager or a product owner is answered; the role is
 * checked before the database is opened.
 *
 * Every change answers with the section as it now stands.
 */
export function createTaggingHandlers(deps: TaggingHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  /** Runs `work` for a staff member, and answers with the report's tagging. */
  async function asStaff(
    request: Request,
    reference: string,
    work: (db: Db, personaId: string) => Promise<Response | null>,
  ): Promise<Response> {
    const visitor = deps.getVisitor(request);
    const refused = refusalFor(visitor, STAFF_ROLES);
    if (refused || !visitor.persona) {
      return refused ?? refuse(403, "forbidden", "The persona you are acting as may not do this.");
    }

    try {
      const db = deps.getDb();
      const stopped = await work(db, visitor.persona.id);
      if (stopped) return stopped;
      const tagging = await getCardTagging(db, reference);
      if (!tagging) return NO_REPORT();
      deps.startDueJobs?.();
      return json(200, { tagging });
    } catch (error) {
      logError("[tags] request failed", error);
      return refuse(
        503,
        "unavailable",
        "The report's tags could not be loaded or changed right now. Please try again.",
      );
    }
  }

  async function tagIdFrom(request: Request): Promise<Record<string, unknown> | null> {
    const body: unknown = await request.json().catch(() => null);
    if (typeof body !== "object" || body === null) return null;
    const fields = body as Record<string, unknown>;
    return typeof fields.tagId === "string" && fields.tagId.length <= 100 ? fields : null;
  }

  function stopFor(result: TagChangeResult): Response | null {
    switch (result.status) {
      case "ok":
        return null;
      case "not_found":
        return NO_REPORT();
      case "invalid_label":
        return BAD_LABEL();
      case "unknown_tag":
        return refuse(400, "unknown_tag", "That tag is not in the tag list.");
      case "no_proposal":
        return refuse(409, "no_proposal", "There is no undecided proposal of that tag for this report.");
    }
  }

  const BAD_BODY = () => refuse(400, "invalid_request", "Send a tag id.");
  const BAD_LABEL = () =>
    refuse(
      400,
      "invalid_request",
      "Send either a tag id, or a label of 1 to 40 visible characters for a new tag.",
    );

  return {
    /** The tagging section: tags, undecided proposals, addable tags and the job's state. */
    async getTagging(request: Request, context: ReportContext): Promise<Response> {
      const { reference } = await context.params;
      return asStaff(request, reference, async () => null);
    },

    /**
     * Adds a tag by hand. Body: `{ tagId }` for a tag in the tag list, or
     * `{ label }` to add the tag with that label, making it if there is none.
     * Exactly one of the two.
     */
    async addTag(request: Request, context: ReportContext): Promise<Response> {
      const { reference } = await context.params;
      return asStaff(request, reference, async (db, personaId) => {
        const body: unknown = await request.json().catch(() => null);
        if (typeof body !== "object" || body === null) return BAD_LABEL();
        const { tagId, label } = body as Record<string, unknown>;
        if (label === undefined) {
          if (typeof tagId !== "string" || tagId.length > 100) return BAD_LABEL();
          return stopFor(await addReportTag(db, { reference, tagId, personaId }));
        }
        if (tagId !== undefined || normalizeTagLabel(label) === null) return BAD_LABEL();
        return stopFor(await addReportTagByLabel(db, { reference, label, personaId }));
      });
    },

    /** Removes a tag from the report. Body: `{ tagId }`. */
    async removeTag(request: Request, context: ReportContext): Promise<Response> {
      const { reference } = await context.params;
      return asStaff(request, reference, async (db, personaId) => {
        const body = await tagIdFrom(request);
        if (!body) return BAD_BODY();
        return stopFor(
          await removeReportTag(db, { reference, tagId: body.tagId as string, personaId }),
        );
      });
    },

    /** Approves or dismisses one AI proposal. Body: `{ tagId, decision }`. */
    async decideProposal(request: Request, context: ReportContext): Promise<Response> {
      const { reference } = await context.params;
      return asStaff(request, reference, async (db, personaId) => {
        const body = await tagIdFrom(request);
        if (!body || (body.decision !== "approve" && body.decision !== "dismiss")) {
          return refuse(400, "invalid_request", "Send a tag id and a decision: approve or dismiss.");
        }
        return stopFor(
          await decideTagProposal(db, {
            reference,
            tagId: body.tagId as string,
            decision: body.decision,
            personaId,
          }),
        );
      });
    },

    /** Retries a failed job of this report. Any other job is left alone. */
    async retryJob(request: Request, context: JobContext): Promise<Response> {
      const { reference, jobId } = await context.params;
      return asStaff(request, reference, async (db) => {
        const tagging = await getCardTagging(db, reference);
        if (!tagging) return NO_REPORT();
        // Only the job this card shows can be retried from it.
        if (!UUID_PATTERN.test(jobId) || tagging.job?.id !== jobId) {
          return refuse(404, "not_found", "This report has no such job.");
        }
        const retried = await retryJob(db, jobId);
        return retried
          ? null
          : refuse(409, "not_failed", "Only a failed job can be retried.");
      });
    },
  };
}
