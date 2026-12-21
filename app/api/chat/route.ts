import { setTracingDisabled } from "@openai/agents";
import { runLegalResearchAgent } from "@/lib/agent/legal-research";
import { getVisitor } from "@/lib/access/persona";
import { createChatHandler } from "@/lib/chat/handler";
import { appendMessage } from "@/lib/conversations/store";
import { getDb } from "@/lib/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Conversations are not exported to OpenAI's tracing dashboard.
setTracingDisabled(true);

export const POST = createChatHandler({
  getVisitor: (request) => getVisitor(process.env, request),
  getProviderEnv: () => process.env,
  runAgent: runLegalResearchAgent,
  // getDb throws when DATABASE_URL is missing; the handler logs that and
  // still answers, so the chat keeps working without a database.
  transcript: {
    saveAttorneyMessage: (conversationId, message) =>
      appendMessage(getDb(), { ...message, conversationId, role: "user" }),
    saveEsquireMessage: (conversationId, content, id) =>
      appendMessage(getDb(), {
        id,
        conversationId,
        role: "assistant",
        content,
      }),
  },
});
