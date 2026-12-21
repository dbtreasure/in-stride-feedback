import { taggingRoutes } from "@/lib/tags/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A staff member retries a failed background job of this report. */
export const POST = taggingRoutes.retryJob;
