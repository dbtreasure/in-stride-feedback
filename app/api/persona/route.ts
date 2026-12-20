import { createPersonaHandler } from "@/lib/access/persona-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The persona switcher in the top bar posts here. */
export const POST = createPersonaHandler({ env: process.env });
