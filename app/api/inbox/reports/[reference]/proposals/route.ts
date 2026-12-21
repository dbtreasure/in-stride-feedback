import { taggingRoutes } from "@/lib/tags/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A staff member approves or dismisses an AI proposal. Body: `{ tagId, decision }`. */
export const POST = taggingRoutes.decideProposal;
