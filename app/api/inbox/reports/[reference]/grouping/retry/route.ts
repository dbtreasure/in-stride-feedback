import { groupRoutes } from "@/lib/groups/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Retries the report's failed group proposal job. */
export const POST = groupRoutes.retryJob;
