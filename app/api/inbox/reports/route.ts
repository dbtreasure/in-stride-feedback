import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { createInboxHandlers } from "@/lib/inbox/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createInboxHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
});

/** Using the Inbox is what moves waiting background jobs along (docs/adr/0002). */
export async function GET(request: Request): Promise<Response> {
  const response = await handlers.GET(request);
  if (response.ok) startDueJobs();
  return response;
}
