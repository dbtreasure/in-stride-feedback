import { setTracingDisabled } from "@openai/agents";
import { runLegalResearchAgent } from "@/lib/agent/legal-research";
import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
} from "@/lib/access/gate";
import { randomUUID } from "node:crypto";
import { createChatHandler } from "@/lib/chat/handler";
import { appendMessage } from "@/lib/conversations/store";
import { getDb } from "@/lib/db/client";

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
  // getDb throws when DATABASE_URL is missing; the handler logs that and
  // still answers, so the chat keeps working without a database.
  transcript: {
    saveAttorneyMessage: (conversationId, message) =>
      appendMessage(getDb(), { ...message, conversationId, role: "user" }),
    saveEsquireMessage: (conversationId, content) =>
      appendMessage(getDb(), {
        id: randomUUID(),
        conversationId,
        role: "assistant",
        content,
      }),
  },
});
