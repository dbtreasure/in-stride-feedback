"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { track } from "@/lib/analytics/events";
import { keepFocus } from "@/components/feedback/CommentBox";
import { PromptCard } from "@/components/feedback/PromptCard";
import { ChatHeader } from "./ChatHeader";
import { EvidenceMatrix } from "./EvidenceMatrix";
import {
  ChatRequestError,
  fetchFeedbackPrompt,
  streamChatReply,
  type ChatPayload,
} from "@/lib/chat/client";
import type { PromptView } from "@/lib/conversations/store";
import { SCENARIOS, type ScenarioId } from "@/lib/scenarios/transcripts";
import { CHAT_LIMITS, type ChatMessage } from "@/lib/chat/types";
import "./prompt-reminder.css";

interface UiMessage extends ChatMessage {
  /** Stable id, so later features can refer to a specific message. */
  id: string;
  /** True when the user stopped the reply before it finished. */
  stopped?: boolean;
  /** The feedback prompt this Esquire reply earned, if any. */
  prompt?: PromptView;
  /** The scripted turn this Esquire reply played, if it was one. */
  scripted?: ScenarioStep;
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

/**
 * The evidence matrix to draw for a reply: only a scripted reply that
 * arrived whole has one. Anything else is shown as the text it is.
 */
function matrixOf(message: UiMessage) {
  if (!message.scripted || message.stopped) return undefined;
  const turn = SCENARIOS[message.scripted.id].turns[message.scripted.step];
  return turn?.matrix && turn.esquire === message.content ? turn.matrix : undefined;
}

function newId(): string {
  return crypto.randomUUID();
}

export function Chat({
  configured,
  conversationId,
  onReset,
  onStartScenario,
  focusOnMount = false,
}: {
  configured: boolean;
  /** Turns are stored on the server under this conversation. */
  conversationId: string;
  /** Called when the attorney starts a new conversation. */
  onReset?: () => void;
  /** Start a fresh rehearsal if this page inherited a previous session. */
  onStartScenario?: () => string;
  focusOnMount?: boolean;
}) {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [input, setInput] = useState("");
  /** The scenario being played and the index of its next scripted turn. */
  const [scenario, setScenario] = useState<ScenarioStep | null>(null);

  /** Feedback prompts the attorney has rated or dismissed in this chat. */
  const [settledPrompts, setSettledPrompts] = useState<readonly string[]>([]);
  /** The prompt whose card was last seen scrolling out of sight, if any. */
  const [hiddenPromptId, setHiddenPromptId] = useState<string | null>(null);

  // Classify in turn order so each check sees tasks recognised by the last
  // one. The composer stays available while those checks are pending.
  const checks = useRef(Promise.resolve());
  const [checkingScenario, setCheckingScenario] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // Reading or rating feedback takes precedence over following a stream.
  const readingFeedback = useRef(false);
  const engagedPrompts = useRef(new Set<string>());
  const openPromptRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const inputId = useId();
  const hintId = useId();

  const busy = phase.name === "waiting" || phase.name === "streaming";
  const draft = phase.name === "streaming" ? phase.draft : "";

  useEffect(() => {
    const el = scrollRef.current;
    // An empty chat is read from its top; a conversation follows its end.
    if (el && messages.length > 0 && !readingFeedback.current) el.scrollTop = el.scrollHeight;
  }, [messages, phase]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // The latest feedback prompt still waiting for an answer, if any.
  const openMessage = messages.findLast(
    ({ prompt }) => prompt && !prompt.report && !settledPrompts.includes(prompt.id),
  );
  const openPromptId = openMessage?.prompt?.id ?? null;

  // Later replies can push that prompt's card out of sight. Watch for it, so
  // a way back can be offered by the composer (see `showOpenPrompt`).
  useEffect(() => {
    const card = openPromptRef.current;
    if (openPromptId === null || !card) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setHiddenPromptId(entry.intersectionRatio >= 0.99 ? null : openPromptId);
    }, { threshold: 0.99 });
    observer.observe(card);
    return () => observer.disconnect();
  }, [openPromptId, openMessage?.id]);

  useEffect(() => {
    if (focusOnMount) inputRef.current?.focus();
  }, [focusOnMount]);

  /** Asks the assistant to answer `history`, whose last message is the user's. */
  const requestReply = useCallback(async (
    history: UiMessage[],
    scripted?: ScenarioStep,
    activeConversationId = conversationId,
  ) => {
    const controller = new AbortController();
    readingFeedback.current = false;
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
          ? { conversationId: activeConversationId, scenario: { ...scripted, messageId: last.id } }
          : {
              conversationId: activeConversationId,
              messages: history.map(({ id, role, content }) => ({ id, role, content })),
            };
      const { content, replyId } = await streamChatReply(
        payload,
        {
          signal: controller.signal,
          onText: (text) => {
            received = text;
            setPhase({ name: "streaming", draft: text });
          },
        },
      );
      // A check for an earlier reply may have finished during this stream.
      // Append to the current transcript, including any card it just gained.
      setMessages((current) => [
        ...current,
        { id: replyId, role: "assistant", content, scripted },
      ]);
      setPhase({ name: "idle" });
      if (scripted) {
        setScenario({ id: scripted.id, step: scripted.step + 1 });
        setCheckingScenario(true);
      }
      checks.current = checks.current.then(async () => {
        const prompt = await fetchFeedbackPrompt(activeConversationId, replyId);
        if (scripted) setCheckingScenario(false);
        if (!prompt || controller.signal.aborted) return;
        if (sessionStorage.getItem(`esquire:prompt-settled:${prompt.id}`)) return;
        // A typed complaint can bring an unanswered invitation back beside
        // the current reply. Keep its original task, trigger and report ID.
        // Never unmount a card while someone is interacting with it.
        const resurface = !scripted && prompt.messageId !== replyId &&
          !engagedPrompts.current.has(prompt.id) && !readingFeedback.current;
        setMessages((current) => {
          const existing = current.find((message) => message.prompt?.id === prompt.id);
          if (existing && !resurface) return current;
          const target = resurface || !current.some(({ id }) => id === prompt.messageId)
            ? replyId
            : prompt.messageId;
          return current.map((message) => {
            if (message.id === target) return { ...message, prompt };
            return message === existing ? { ...message, prompt: undefined } : message;
          });
        });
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
          const partial: UiMessage = {
            id: newId(), role: "assistant", content: received, stopped: true,
          };
          setMessages((current) => [...current, partial]);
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
    if (!turn || busy || checkingScenario) return;
    const message: UiMessage = { id: newId(), role: "user", content: turn.attorney };
    setMessages((current) => [...current, message]);
    setScenario(step);
    const id = step.step === 0 ? onStartScenario?.() : conversationId;
    void requestReply([...messages, message], step, id);
  }

  function send(text: string, source: "typed" | "example" = "typed") {
    const content = text.trim();
    if (!content || busy) return;
    const message: UiMessage = { id: newId(), role: "user", content };
    const history = [...messages, message];
    setMessages((current) => [...current, message]);
    // A typed follow-up takes over from the script. Keep its history and
    // any pending feedback, but retire the canned next question.
    setScenario(null);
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

  /**
   * Brings the open feedback prompt's own card back into view. A mouse click
   * leaves focus where it was (the button keeps it out with `keepFocus`). A
   * keyboard user, whose focus is on the button about to disappear, is put
   * on the card's ratings.
   */
  function showOpenPrompt(event: MouseEvent<HTMLButtonElement>) {
    const card = openPromptRef.current;
    if (!card) return;
    readingFeedback.current = true;
    const fromKeyboard = document.activeElement === event.currentTarget;
    card.scrollIntoView({ block: "nearest" });
    if (fromKeyboard) {
      card.querySelector<HTMLButtonElement>('[role="group"] button')?.focus();
    }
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
    <section
      className="esquire chat"
      aria-label="Conversation with the legal research assistant"
    >
      <ChatHeader>
        {/* The two rehearsal scenarios. Each starts from an empty chat, so
            they rest once a conversation is under way; the one being played
            stays marked. */}
        <ul className="scenarios" aria-label="Rehearsal scenarios">
          {Object.values(SCENARIOS).map(({ id, label, shortLabel }) => (
            <li key={id}>
              {/* The short name is what shows; the accessible name starts
                  with it and goes on to the scenario's full label. */}
              <button
                type="button"
                className="button"
                aria-pressed={scenario?.id === id}
                onClick={() => play({ id, step: 0 })}
                disabled={busy || !empty}
              >
                {shortLabel}
                <span className="visually-hidden">. {label}</span>
              </button>
            </li>
          ))}
        </ul>
      </ChatHeader>

      <div className="transcript" ref={scrollRef} tabIndex={0} aria-label="Messages">
        {!configured && (
          <div className="notice notice-setup" role="status">
            <strong>Setup needed.</strong> The server has no{" "}
            <code>OPENAI_API_KEY</code>, so the assistant cannot answer yet. Copy{" "}
            <code>.env.example</code> to <code>.env.local</code>, add a
            development key, and restart the server.
          </div>
        )}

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
          </div>
        )}

        <ol className="messages" role="log" aria-live="polite" aria-relevant="additions">
          {messages.map((message) => {
            const matrix = matrixOf(message);
            return (
              <li key={message.id} className={`message message-${message.role}`}>
                {message.role === "user" ? (
                  <span className="visually-hidden">You</span>
                ) : (
                  <b className="author">Esquire</b>
                )}
                {matrix ? (
                  <div className="bubble bubble-matrix">
                    <EvidenceMatrix matrix={matrix} />
                  </div>
                ) : (
                  <div className="bubble">{message.content}</div>
                )}
                {message.stopped && <small className="meta">Stopped early</small>}
                {message.prompt && (
                  <PromptCard
                    prompt={message.prompt}
                    conversationId={conversationId}
                    cardRef={message.prompt.id === openPromptId ? openPromptRef : undefined}
                    onRate={() => {
                      readingFeedback.current = true;
                      if (message.prompt) engagedPrompts.current.add(message.prompt.id);
                    }}
                    onSettled={() => {
                      const settled = message.prompt?.id;
                      if (settled) {
                        setSettledPrompts((current) => [...current, settled]);
                        sessionStorage.setItem(`esquire:prompt-settled:${settled}`, "1");
                      }
                    }}
                  />
                )}
              </li>
            );
          })}
        </ol>

        {/* The in-progress reply sits outside the live log so screen readers
            hear the finished message once, not every streamed fragment. */}
        {busy && (
          <div className="message message-assistant" aria-hidden="true">
            <b className="author">Esquire</b>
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
            <button
              type="button"
              className="button"
              onClick={() => play(scenario)}
              disabled={checkingScenario}
            >
              Continue scenario
            </button>
            <small className="hint" role="status">
              {checkingScenario ? "Checking for feedback…" : `Next: “${nextScripted.attorney}”`}
            </small>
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

      <div className="chat-foot">
        {openPromptId !== null && hiddenPromptId === openPromptId && (
          <div className="prompt-reminder">
            <button
              type="button"
              className="button button-quiet"
              onMouseDown={keepFocus}
              onClick={showOpenPrompt}
            >
              Rate the earlier result
            </button>
          </div>
        )}

        <form className="composer" onSubmit={onSubmit}>
          <label htmlFor={inputId} className="visually-hidden">
            Your question
          </label>
          <div className="compose">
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
          <div className="composer-row">
            <small id={hintId} className="hint">
              Enter to send, Shift+Enter for a new line.
            </small>
            {!empty && (
              <button type="button" className="button button-quiet" onClick={reset}>
                New conversation
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}
