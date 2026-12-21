import { STAFF_ROLES, refusalFor, type Visitor } from "@/lib/access/persona";
import type { Db } from "@/lib/db/client";
import { retryReportJob } from "@/lib/jobs/report";
import { getCardGrouping, getGroupReview } from "./store";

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

type ReportContext = { params: Promise<{ reference: string }> };

function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refuse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

const NO_REPORT = () => refuse(404, "not_found", "There is no report with this reference.");

/** Staff can review groups and retry failed proposals. Changes go through /api/staff. */
export function createGroupHandlers(deps: GroupHandlerDeps) {
  const logError = deps.logError ?? ((m, e) => console.error(m, e));

  async function asStaff(
    request: Request,
    work: (db: Db) => Promise<Response>,
  ): Promise<Response> {
    const refused = refusalFor(deps.getVisitor(request), STAFF_ROLES);
    if (refused) return refused;
    try {
      const response = await work(deps.getDb());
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

  async function retiredMutation(request: Request): Promise<Response> {
    const refused = refusalFor(deps.getVisitor(request), STAFF_ROLES);
    return refused ?? refuse(410, "gone", "Use the Inbox to change group membership.");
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

    approve: retiredMutation,
    place: retiredMutation,

    /** One report's grouping: what staff decided, AI's proposal, and the job's state. */
    async getGrouping(request: Request, context: ReportContext): Promise<Response> {
      const { reference } = await context.params;
      return asStaff(request, (db) => grouping(db, reference));
    },

    /** Retries the report's group proposal job if it has failed. */
    async retryJob(request: Request, context: ReportContext): Promise<Response> {
      return asStaff(request, async (db) => {
        const { reference } = await context.params;
        const section = await getCardGrouping(db, reference);
        if (!section) return NO_REPORT();
        const retried = section.job && await retryReportJob(db, reference, section.job.id) === "retried";
        if (!retried) return refuse(409, "not_failed", "Only a failed job can be retried.");
        return grouping(db, reference);
      });
    },
  };
}
