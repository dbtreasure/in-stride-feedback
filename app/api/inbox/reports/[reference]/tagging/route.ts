import { taggingRoutes } from "@/lib/tags/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The tagging section of a triage card: tags, AI proposals and the job's state. */
export const GET = taggingRoutes.getTagging;
