import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { createReportHandlers } from "@/lib/reports/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createReportHandlers({
  checkAccess: (request) =>
    decideAccess(
      getAccessConfig(process.env),
      readCookie(request.headers.get("cookie"), ACCESS_COOKIE),
    ),
  getPersona: (request) => getVisitor(process.env, request).persona,
  getDb,
  // The job written with the report is started once the attorney has her answer.
  onReportCreated: (report) => startDueJobs(report.id),
});

export const GET = handlers.GET;
export const POST = handlers.POST;
