import { setTracingDisabled } from "@openai/agents";
import { runLegalResearchAgent } from "@/lib/agent/legal-research";
import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import { createChatHandler } from "@/lib/chat/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Conversations are not exported to OpenAI's tracing dashboard.
setTracingDisabled(true);

export const POST = createChatHandler({
  checkAccess: (request) =>
    decideAccess(
      getAccessConfig(process.env),
      readCookie(request.headers.get("cookie"), ACCESS_COOKIE),
    ),
  getApiKey: () => process.env.OPENAI_API_KEY,
  runAgent: runLegalResearchAgent,
});
