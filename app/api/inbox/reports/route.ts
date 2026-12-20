import { getVisitor } from "@/lib/access/persona";
import { getDb } from "@/lib/db/client";
import { createInboxHandlers } from "@/lib/inbox/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createInboxHandlers({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
});

export const GET = handlers.GET;
