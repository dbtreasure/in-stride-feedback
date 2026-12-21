import { handoffRoutes } from "@/lib/linear/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The Linear drafts for the given work items, made if missing. Saved in In Stride only. Product owner only. */
export const POST = handoffRoutes.prepare;

/** Saves the wording of drafts. Nothing is sent to Linear. Product owner only. */
export const PUT = handoffRoutes.save;
