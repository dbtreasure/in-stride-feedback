import { setTracingDisabled } from "@openai/agents";
import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import { getClassifier } from "@/lib/ai/providers";
import { createPromptHandler } from "@/lib/conversations/handler";
import { getDb } from "@/lib/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Conversations are not exported to OpenAI's tracing dashboard.
setTracingDisabled(true);

export const POST = createPromptHandler({
  checkAccess: (request) =>
    decideAccess(
      getAccessConfig(process.env),
      readCookie(request.headers.get("cookie"), ACCESS_COOKIE),
    ),
  getDb,
  getClassifier: () => getClassifier(process.env),
});
