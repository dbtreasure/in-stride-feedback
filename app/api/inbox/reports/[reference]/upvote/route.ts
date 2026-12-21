import { internalRoutes } from "@/lib/triage/internal-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = internalRoutes.upvote;
export const DELETE = internalRoutes.removeUpvote;
