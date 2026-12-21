"use client";

import { recordingUrl } from "@/lib/analytics/replay";
import { useRef, useState } from "react";
import type { ReportContext } from "@/lib/inbox/rows";
import { accountLabel, requestBehindPrompt, whatHappened } from "@/lib/inbox/view";
import {
  customerLabel,
  firmLabel,
  roleLabel,
  whyEsquireAsked,
  type TriageCardView,
} from "@/lib/triage/card-view";
import { BrandMark, type Brand } from "./BrandMark";

// Fallbacks for external tools without a linked record.
const PREVIEWS = {
  replay: {
    brand: "PostHog",
    action: "Replay session",
    title: "PostHog session",
    lines: [
      "PostHog is not connected in this demo, so there is no session replay to open.",
      "Once connected, this opens the recording of the session the report was sent from.",
    ],
  },
  trace: {
    brand: "Logfire",
    action: "View trigger trace",
    title: "Logfire event trace",
    lines: [
      "Logfire is not connected in this demo, so there is no trace to open.",
      "The reason recorded when Esquire asked is the one shown above.",
    ],
  },
  person: {
    brand: "PostHog",
    action: "User activity",
    title: "PostHog user activity",
    lines: [
      "PostHog is not connected in this demo, so no product activity is shown for this customer.",
    ],
  },
  crm: {
    brand: "HubSpot",
    action: "Contact",
    title: "HubSpot contact",
    lines: [
      "HubSpot is not connected in this demo, so no contact record is shown for this customer.",
    ],
  },
} as const satisfies Record<string, { brand: Brand; action: string; title: string; lines: readonly string[] }>;

type PreviewKey = keyof typeof PREVIEWS;

/**
 * The card's context, kept short: what happened, why we asked and who the
 * customer is. Every sentence comes from what was recorded; nothing is
 * inferred. The conversation opens in a bounded view of its own, so the card
 * keeps its place.
 */
export function TriageContext({
  card,
  context,
}: {
  card: TriageCardView;
  context: ReportContext;
}) {
  const [opened, setOpened] = useState<PreviewKey | null>(null);
  const conversation = useRef<HTMLDialogElement>(null);
  const why = whyEsquireAsked(card.trigger);
  const account = accountLabel(context.firmMonthlyRecurringRevenueCents);
  const attributed = card.customerName !== null || card.firmName !== null;
  const messages = card.excerpt.length;
  const replayUrl = recordingUrl(context.recordingId);
  const analyticsEnabled = Boolean(process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim());

  const outbound = (key: PreviewKey) => (
    <button
      type="button"
      className="out"
      aria-expanded={opened === key}
      title={`Demo preview: ${PREVIEWS[key].brand} is not connected`}
      data-preview={key}
      onClick={() => setOpened(opened === key ? null : key)}
    >
      <BrandMark brand={PREVIEWS[key].brand} />
      <b>{PREVIEWS[key].brand}</b> {PREVIEWS[key].action} <em aria-hidden="true">↗</em>
    </button>
  );

  const preview = (key: PreviewKey) =>
    opened === key && (
      <div className="preview" data-testid="triage-demo-preview">
        <div className="bar">
          <b>{PREVIEWS[key].title} · Demo</b>
          <button type="button" aria-label="Close preview" onClick={() => setOpened(null)}>
            ×
          </button>
        </div>
        {PREVIEWS[key].lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    );

  return (
    <>
      <section className="source" aria-label="What happened">
        <h3>What happened</h3>
        <p data-testid="triage-card-what-happened">
          {whatHappened({
            source: context.source,
            taskTitle: context.taskTitle,
            customerName: card.customerName,
            request: requestBehindPrompt(card.excerpt),
          })}
        </p>
        <div className="bar">
          {messages > 0 ? (
            <button
              type="button"
              className="out"
              aria-haspopup="dialog"
              onClick={() => conversation.current?.showModal()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M4 5h16v11H9l-5 4Z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
              </svg>
              <b>Conversation</b> {messages} {messages === 1 ? "message" : "messages"}
            </button>
          ) : (
            <span className="dim">No conversation with this report</span>
          )}
          {context.source !== "email" && (
            replayUrl ? (
              <a href={replayUrl} className="out" target="_blank" rel="noopener noreferrer">
                <BrandMark brand="PostHog" />
                <b>PostHog</b> Replay session <em aria-hidden="true">↗</em>
              </a>
            ) : analyticsEnabled ? (
              <span className="dim">No PostHog recording was captured for this report.</span>
            ) : outbound("replay")
          )}
        </div>
        {preview("replay")}
      </section>

      <section className="source" aria-label="Why we asked">
        <h3>Why we asked</h3>
        <p>
          {why.outcome && (
            <>
              <span data-testid="triage-card-trigger-outcome">{why.outcome}</span>.{" "}
            </>
          )}
          <span data-testid="triage-card-trigger-reason">
            {context.source === "email" ? "Esquire did not ask. This report arrived by email." : why.reason}
          </span>
        </p>
        {card.trigger && (
          <>
            <div className="bar">{outbound("trace")}</div>
            {preview("trace")}
          </>
        )}
      </section>

      <section className="source" aria-label="Who they are">
        <h3>Who they are</h3>
        {attributed ? (
          <p data-testid="triage-card-who">
            {customerLabel(card.customerName)} · {firmLabel(card.firmName)}
            {account && <> · Account: {account}</>}
          </p>
        ) : (
          <p data-testid="triage-card-who">Not attributed to an attorney or a firm.</p>
        )}
        {attributed && (
          <>
            <div className="bar">
              {!analyticsEnabled && outbound("person")}
              {outbound("crm")}
            </div>
            {preview("person")}
            {preview("crm")}
          </>
        )}
      </section>

      {messages > 0 && (
        <dialog
          ref={conversation}
          className="report-window"
          aria-label={`Conversation for report ${card.reference}`}
          data-testid="triage-card-transcript"
          onClick={(event) => {
            // A click on the backdrop, outside the window itself, closes it.
            if (event.target === event.currentTarget) event.currentTarget.close();
          }}
        >
          <div className="report-top">
            <b>
              Conversation · {messages} {messages === 1 ? "message" : "messages"}
            </b>
            <button
              type="button"
              className="exit"
              aria-label="Close conversation"
              onClick={() => conversation.current?.close()}
            >
              ×
            </button>
          </div>
          <ol className="thread" data-testid="triage-card-excerpt">
            {card.excerpt.map((message) => (
              <li key={message.id} data-role={message.role} data-earned={message.earnedPrompt || undefined}>
                <div className="tagline">
                  <b>{roleLabel(message.role)}</b>
                  {message.earnedPrompt && (
                    <span className="label" data-testid="triage-card-earned-prompt">
                      Earned the feedback prompt
                    </span>
                  )}
                </div>
                <p>{message.content}</p>
              </li>
            ))}
          </ol>
          <small className="report-foot">
            The conversation up to the point the report was prompted or sent.
          </small>
        </dialog>
      )}
    </>
  );
}
