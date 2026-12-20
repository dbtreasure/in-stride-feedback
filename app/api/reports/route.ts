import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import { getDb } from "@/lib/db/client";
import { createReportHandlers } from "@/lib/reports/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createReportHandlers({
  checkAccess: (request) =>
    decideAccess(
      getAccessConfig(process.env),
      readCookie(request.headers.get("cookie"), ACCESS_COOKIE),
    ),
  getDb,
});

export const GET = handlers.GET;
export const POST = handlers.POST;
