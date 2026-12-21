import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { createCommentHandler } from "@/lib/reports/comment-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = createCommentHandler({
  checkAccess: (request) =>
    decideAccess(
      getAccessConfig(process.env),
      readCookie(request.headers.get("cookie"), ACCESS_COOKIE),
    ),
  getPersona: (request) => getVisitor(process.env, request).persona,
  getDb,
  // The reassessment written with the comment is started once the attorney has her answer.
  onCommentSaved: (report) => startDueJobs(report.id),
});
