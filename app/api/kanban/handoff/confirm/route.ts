import { handoffRoutes } from "@/lib/linear/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Confirm and create: the one route that creates Linear issues. Product owner only. */
export const POST = handoffRoutes.confirm;
