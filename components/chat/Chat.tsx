"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { track } from "@/lib/analytics/events";
import { PromptCard } from "@/components/feedback/PromptCard";
import {
  ChatRequestError,
  fetchFeedbackPrompt,
  streamChatReply,
  type ChatPayload,
} from "@/lib/chat/client";
import type { PromptView } from "@/lib/conversations/store";
import { SCENARIOS, type ScenarioId } from "@/lib/scenarios/transcripts";
import { CHAT_LIMITS, type ChatMessage } from "@/lib/chat/types";

interface UiMessage extends ChatMessage {
  /** Stable id, so later features can refer to a specific message. */
  id: string;
  /** True when the user stopped the reply before it finished. */
  stopped?: boolean;
  /** The feedback prompt this Esquire reply earned, if any. */
  prompt?: PromptView;
}

/** A scripted turn to play instead of asking the live assistant. */
interface ScenarioStep {
  id: ScenarioId;
  step: number;
}

type Phase =
  | { name: "idle" }
  | { name: "waiting" }
  | { name: "streaming"; draft: string }
  | { name: "error"; message: string; needsSetup: boolean };

const EXAMPLES = [
  "A tenant in the fictional state of Meridian stopped paying rent after the landlord ignored a broken freight lift. What defences might the tenant raise?",
  "Outline the elements of a negligent misrepresentation claim, using an invented case to illustrate each one.",
  "Draft a short research plan for a non-compete dispute between two made-up logistics companies.",
];

function newId(): string {
  return crypto.randomUUID();
}

export function Chat({
  configured,
  conversationId,
  onReset,
  focusOnMount = false,
}: {
  configured: boolean;
  /** Turns are stored on the server under this conversation. */
  conversationId: string;
  /** Called when the attorney starts a new conversation. */
  onReset?: () => void;
  focusOnMount?: boolean;
}) {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [input, setInput] = useState("");
  /** The scenario being played and the index of its next scripted turn. */
  const [scenario, setScenario] = useState<ScenarioStep | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const inputId = useId();
  const hintId = useId();

  const busy = phase.name === "waiting" || phase.name === "streaming";
  const draft = phase.name === "streaming" ? phase.draft : "";

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, phase]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (focusOnMount) inputRef.current?.focus();
  }, [focusOnMount]);

  /** Asks the assistant to answer `history`, whose last message is the user's. */
  const requestReply = useCallback(async (history: UiMessage[], scripted?: ScenarioStep) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase({ name: "waiting" });

    // Analytics carry turn numbers, timings and error codes only.
    const turn = history.filter((message) => message.role === "user").length;
    const startedAt = performance.now();
    const elapsed = () => Math.round(performance.now() - startedAt);

    let received = "";
    try {
      const last = history.at(-1);
      const payload: ChatPayload =
        scripted && last
          ? { conversationId, scenario: { ...scripted, messageId: last.id } }
          : {
              conversationId,
              messages: history.map(({ id, role, content }) => ({ id, role, content })),
            };
      const reply = await streamChatReply(
        payload,
        {
          signal: controller.signal,
          onText: (text) => {
            received = text;
            setPhase({ name: "streaming", draft: text });
          },
        },
      );
      const replyId = newId();
      setMessages([...history, { id: replyId, role: "assistant", content: reply }]);
      setPhase({ name: "idle" });
      if (scripted) setScenario({ id: scripted.id, step: scripted.step + 1 });
      // Ask, without holding anything up, whether this reply earned a
      // feedback prompt. The card appears under the reply if it did.
      void fetchFeedbackPrompt(conversationId).then((prompt) => {
        if (!prompt || controller.signal.aborted) return;
        setMessages((current) =>
          current.map((message) =>
            message.id === replyId ? { ...message, prompt } : message,
          ),
        );
      });
      track({
        name: "chat_reply_completed",
        properties: { turn, duration_ms: elapsed(), stopped: false },
      });
    } catch (error) {
      if (controller.signal.aborted) {
        // Stopped by the user: keep whatever had arrived.
        track({
          name: "chat_reply_completed",
          properties: { turn, duration_ms: elapsed(), stopped: true },
        });
        if (received.trim()) {
          setMessages([
            ...history,
            { id: newId(), role: "assistant", content: received, stopped: true },
          ]);
          setPhase({ name: "idle" });
        } else {
          setPhase({
            name: "error",
            message: "You stopped the reply before it started.",
            needsSetup: false,
          });
        }
        return;
      }
      const known = error instanceof ChatRequestError;
      track({
        name: "chat_reply_failed",
        properties: { turn, error_code: known ? error.code : "unknown" },
      });
      setPhase({
        name: "error",
        message: known
          ? error.message
          : "Something went wrong. Please try again.",
        needsSetup:
          known &&
          (error.code === "missing_config" ||
            error.code === "upstream_auth" ||
            error.code === "access_locked"),
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [conversationId]);

  /** Plays one scripted turn of a scenario. */
  function play(step: ScenarioStep) {
    const turn = SCENARIOS[step.id].turns[step.step];
    if (!turn || busy) return;
    const history: UiMessage[] = [
      ...messages,
      { id: newId(), role: "user", content: turn.attorney },
    ];
    setMessages(history);
    setScenario(step);
    void requestReply(history, step);
  }

  function send(text: string, source: "typed" | "example" = "typed") {
    const content = text.trim();
    if (!content || busy) return;
    const history: UiMessage[] = [
      ...messages,
      { id: newId(), role: "user", content },
    ];
    setMessages(history);
    setInput("");
    track({
      name: "chat_message_sent",
      properties: {
        turn: history.filter((message) => message.role === "user").length,
        source,
      },
    });
    void requestReply(history);
    inputRef.current?.focus();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    send(input);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      send(input);
    }
  }

  function retry() {
    if (busy || messages.at(-1)?.role !== "user") return;
    // A scripted turn that failed is retried as the same scripted turn.
    const scripted =
      scenario &&
      SCENARIOS[scenario.id].turns[scenario.step]?.attorney ===
        messages.at(-1)?.content
        ? scenario
        : undefined;
    void requestReply(messages, scripted);
  }

  function reset() {
    abortRef.current?.abort();
    if (onReset) {
      // The workspace gives the new conversation a fresh chat.
      onReset();
      return;
    }
    setMessages([]);
    setPhase({ name: "idle" });
    setInput("");
    setScenario(null);
    inputRef.current?.focus();
  }

  const nextScripted =
    scenario && phase.name === "idle"
      ? SCENARIOS[scenario.id].turns[scenario.step]
      : undefined;

  const empty = messages.length === 0;
  const atLimit = messages.length >= CHAT_LIMITS.maxMessages - 1;
  const canRetry = phase.name === "error" && messages.at(-1)?.role === "user";

  return (
    <section className="chat" aria-label="Conversation with the legal research assistant">
      {!configured && (
        <div className="notice notice-setup" role="status">
          <strong>Setup needed.</strong> The server has no{" "}
          <code>OPENAI_API_KEY</code>, so the assistant cannot answer yet. Copy{" "}
          <code>.env.example</code> to <code>.env.local</code>, add a
          development key, and restart the server.
        </div>
      )}

      <div className="transcript" ref={scrollRef} tabIndex={0} aria-label="Messages">
        {empty && (
          <div className="welcome">
            <h2>What would you like to research?</h2>
            <p>
              This demo assistant works only with fictional cases, statutes and
              parties. Nothing it says is legal advice.
            </p>
            <ul className="examples" aria-label="Example questions">
              {EXAMPLES.map((example) => (
                <li key={example}>
                  <button type="button" onClick={() => send(example, "example")} disabled={busy}>
                    {example}
                  </button>
                </li>
              ))}
            </ul>
            <ul className="examples scenarios" aria-label="Rehearsal scenarios">
              {Object.values(SCENARIOS).map(({ id, label }) => (
                <li key={id}>
                  <button type="button" onClick={() => play({ id, step: 0 })} disabled={busy}>
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <ol className="messages" role="log" aria-live="polite" aria-relevant="additions">
          {messages.map((message) => (
            <li key={message.id} className={`message message-${message.role}`}>
              <span className="author">
                {message.role === "user" ? "You" : "Assistant"}
              </span>
              <div className="bubble">{message.content}</div>
              {message.stopped && <span className="meta">Stopped early</span>}
              {message.prompt && (
                <PromptCard prompt={message.prompt} conversationId={conversationId} />
              )}
            </li>
          ))}
        </ol>

        {/* The in-progress reply sits outside the live log so screen readers
            hear the finished message once, not every streamed fragment. */}
        {busy && (
          <div className="message message-assistant" aria-hidden="true">
            <span className="author">Assistant</span>
            <div className="bubble">
              {draft || (
                <span className="typing">
                  <span />
                  <span />
                  <span />
                </span>
              )}
            </div>
          </div>
        )}
        <p className="visually-hidden" role="status">
          {busy ? "The assistant is writing a reply." : ""}
        </p>

        {nextScripted && scenario && (
          <div className="scenario-next">
            <button type="button" className="button" onClick={() => play(scenario)}>
              Continue scenario
            </button>
            <p className="hint">Next: “{nextScripted.attorney}”</p>
          </div>
        )}

        {phase.name === "error" && (
          <div className="notice notice-error" role="alert">
            <p>
              <strong>
                {phase.needsSetup ? "Configuration problem." : "No reply."}
              </strong>{" "}
              {phase.message}
            </p>
            {canRetry && (
              <button type="button" className="button" onClick={retry}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>

      <form className="composer" onSubmit={onSubmit}>
        <label htmlFor={inputId} className="visually-hidden">
          Your question
        </label>
        <textarea
          id={inputId}
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            atLimit
              ? "This conversation is full. Start a new one."
              : "Ask a research question…"
          }
          rows={2}
          maxLength={CHAT_LIMITS.maxMessageChars}
          aria-describedby={hintId}
          disabled={atLimit}
        />
        <div className="composer-row">
          <p id={hintId} className="hint">
            Enter to send, Shift+Enter for a new line.
          </p>
          <div className="actions">
            {!empty && (
              <button type="button" className="button button-quiet" onClick={reset}>
                New conversation
              </button>
            )}
            {busy ? (
              <button
                type="button"
                className="button"
                onClick={() => abortRef.current?.abort()}
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                className="button button-primary"
                disabled={!input.trim() || atLimit}
              >
                Send
              </button>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}
