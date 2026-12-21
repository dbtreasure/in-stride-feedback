import { getVisitor } from "@/lib/access/persona";
import { getClassifier } from "@/lib/ai/providers";
import { createPromptHandler } from "@/lib/conversations/handler";
import { getDb } from "@/lib/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = createPromptHandler({
  getVisitor: (request) => getVisitor(process.env, request),
  getDb,
  getClassifier: () => getClassifier(process.env),
});
