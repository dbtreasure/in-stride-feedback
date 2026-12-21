import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { startDueJobs } from "@/lib/jobs/app";
import { createTriageCardHandlers } from "@/lib/triage/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createTriageCardHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
});

/** Using the Inbox is what moves waiting background jobs along (docs/adr/0002). */
export async function GET(
  request: Request,
  context: { params: Promise<{ reference: string }> },
): Promise<Response> {
  const response = await handlers.GET(request, context);
  if (response.ok) startDueJobs();
  return response;
}
