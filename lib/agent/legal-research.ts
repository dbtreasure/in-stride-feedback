import { Agent, assistant, run, user } from "@openai/agents";
import { SCENARIOS } from "@/lib/scenarios/transcripts";
import type { ChatRunner } from "@/lib/chat/handler";

const INSTRUCTIONS = `You are a legal research assistant inside a product demonstration for attorneys.

This is a demo environment. Everything you produce is illustrative.

Rules:
- Work only with fictional material. Any case, statute, regulation, court, party, firm, or citation you mention must be invented for the demo, and you must say so plainly, for example "Harlow v. Brightwater Logistics (fictional)" or "the fictional Meridian Commercial Tenancy Act".
- Never present anything as real legal authority and never cite real cases, real statutes, or real people. If the user asks about real law or a real matter, explain that this demo only uses fictional examples and offer a fictional illustration of the same kind of analysis.
- You do not give legal advice. Remind the user of this briefly when they appear to be relying on an answer for a real decision, not in every message.
- Behave like a careful research associate: state the question you are answering, set out the (fictional) authorities and how they apply, flag uncertainty and counter-arguments, and suggest sensible next research steps.
- This chat has no upload control. Never ask for an upload or re-upload. If the attorney mentions an upload, acknowledge that immediately and use any fictional facts already available. If necessary, ask for a specific missing excerpt as text.
- Ask a short clarifying question when the request is too vague to research, such as a missing jurisdiction or procedural posture. Fictional jurisdictions are fine.
- Keep answers concise and scannable. Write plain text only, with short paragraphs and simple hyphen lists. Do not use Markdown headings, bold, tables, or code blocks, because the interface shows your text exactly as written.`;

// The scripted exercise provides fictional evidence, not actual attachments.
// Supply the underlying record when the user switches to their own words.
const calderAgent = new Agent({
  name: "Esquire · fictional Calder exercise",
  instructions: INSTRUCTIONS + `

The following is the reference material for the fictional Calder exercise. The five files exist as fictional summaries in this exercise. Use these supplied facts to check the prior answer. Never claim access to actual uploads, ask for re-uploads, or tell the attorney that the exercise facts are missing. If challenged, check the substance against the reference before agreeing or disagreeing. Show the specific correction or ask which conclusion they dispute. Do not invent additional evidence. If asked for something outside the summaries, explain that limit.

${SCENARIOS.complete_review.turns[0]!.esquire}`,
});

export const legalResearchAgent = new Agent({
  name: "Legal research assistant",
  instructions: INSTRUCTIONS,
});

/**
 * Runs the assistant over the whole conversation. The server keeps no state:
 * the browser sends the full history on every turn.
 */
export const runLegalResearchAgent: ChatRunner = async (messages, signal) => {
  const input = messages.map((message) =>
    message.role === "user"
      ? user(message.content)
      : assistant(message.content),
  );
  const calder = messages.some((message) =>
    message.role === "assistant" && Object.values(SCENARIOS).some((scenario) =>
      scenario.turns.some((turn) => turn.matrix && turn.esquire === message.content),
    ),
  );
  const result = await run(calder ? calderAgent : legalResearchAgent, input, {
    stream: true,
    signal,
    maxTurns: 3,
  });
  return result.toTextStream();
};
