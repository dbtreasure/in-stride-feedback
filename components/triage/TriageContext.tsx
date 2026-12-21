"use client";

import { recordingUrl } from "@/lib/analytics/replay";
import { useState } from "react";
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
 * inferred. Opening the conversation reveals the recorded excerpt inline.
 */
export function TriageContext({
  card,
  context,
}: {
  card: TriageCardView;
  context: ReportContext;
}) {
  const [opened, setOpened] = useState<PreviewKey | null>(null);
  const why = whyEsquireAsked(card.trigger);
  const account = accountLabel(context.firmMonthlyRecurringRevenueCents);
  const attributed = card.customerName !== null || card.firmName !== null;
  const messages = card.excerpt.length;
  const replayUrl = recordingUrl(context.recordingId);
  const analyticsEnabled = Boolean(process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim());

  const outbound = (key: PreviewKey) => (
    <button
      type="button"
      className="short"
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
      <div className="report-preview" data-testid="triage-demo-preview">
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
    <section className="zone" aria-label="What happened">
      <h3>What happened</h3>
      <p data-testid="triage-card-what-happened">
        {whatHappened({
          source: context.source,
          taskTitle: context.taskTitle,
          customerName: card.customerName,
          request: requestBehindPrompt(card.excerpt),
        })}
      </p>
      {messages > 0 && (
        <details data-testid="triage-card-transcript">
          <summary>Conversation · {messages} {messages === 1 ? "message" : "messages"}</summary>
          <ol className="report-thread" data-testid="triage-card-excerpt">
            {card.excerpt.map((message) => (
              <li key={message.id} data-role={message.role} data-earned={message.earnedPrompt || undefined}>
                <p><b>{roleLabel(message.role)}</b> {message.content}</p>
                {message.earnedPrompt && (
                  <small data-testid="triage-card-earned-prompt">Earned the feedback prompt</small>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
      {context.source !== "email" && replayUrl && (
        <a href={replayUrl} className="plain" target="_blank" rel="noopener noreferrer">
          <BrandMark brand="PostHog" /> Replay session ↗
        </a>
      )}
      <details>
        <summary>Source and account details</summary>
        <div className="report-evidence">
          <h3>Why we asked</h3>
          <p>
            {why.outcome && <><span data-testid="triage-card-trigger-outcome">{why.outcome}</span>.{" "}</>}
            <span data-testid="triage-card-trigger-reason">
              {context.source === "email" ? "Esquire did not ask. This report arrived by email." : why.reason}
            </span>
          </p>
          {context.source !== "email" && !replayUrl && (
            analyticsEnabled ? (
              <small>No PostHog recording was captured for this report.</small>
            ) : <div className="bar">{outbound("replay")}</div>
          )}
          {preview("replay")}
          {card.trigger && <div className="bar">{outbound("trace")}</div>}
          {preview("trace")}
          <h3>Who they are</h3>
          {attributed ? (
            <p data-testid="triage-card-who">
              {customerLabel(card.customerName)} · {firmLabel(card.firmName)}
              {account && <> · {account}</>}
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
        </div>
      </details>
    </section>
  );
}
