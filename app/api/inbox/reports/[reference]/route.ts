import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { createTriageCardHandlers } from "@/lib/triage/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createTriageCardHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
});

export const GET = handlers.GET;
