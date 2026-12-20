/**
 * Optional product analytics (PostHog). Everything here is content-free by
 * construction: events carry counts, durations and short machine codes, never
 * what anyone typed or what the assistant said.
 */

export type AnalyticsEvent =
  | { name: "demo_access_granted" }
  | {
      name: "chat_message_sent";
      properties: { turn: number; source: "typed" | "example" };
    }
  | {
      name: "chat_reply_completed";
      properties: { turn: number; duration_ms: number; stopped: boolean };
    }
  | {
      name: "chat_reply_failed";
      properties: { turn: number; error_code: string };
    };

type SafeValue = number | boolean | string;

const CODE_LIKE = /^[a-z0-9_]{1,40}$/;

/**
 * Last line of defence: keeps numbers, booleans and short lower-case codes,
 * and drops anything that could be free text.
 */
export function safeProperties(
  properties: Record<string, unknown> = {},
): Record<string, SafeValue> {
  const safe: Record<string, SafeValue> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!CODE_LIKE.test(key)) continue;
    if (typeof value === "boolean") safe[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
    else if (typeof value === "string" && CODE_LIKE.test(value)) safe[key] = value;
  }
  return safe;
}

/** Reduces a URL to origin and path, discarding query string and fragment. */
export function scrubUrl(value: unknown): unknown {
  if (typeof value !== "string" || value === "") return value;
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return value.split(/[?#]/)[0];
  }
}

const URL_PROPERTIES = [
  "$current_url",
  "$referrer",
  "$initial_current_url",
  "$initial_referrer",
  "$prev_pageview_pathname",
  "$pathname",
  "$initial_pathname",
] as const;

/** Events PostHog may emit that describe page content or interactions. */
const BLOCKED_EVENTS = new Set([
  "$autocapture",
  "$copy_autocapture",
  "$rageclick",
  "$dead_click",
  "$exception",
]);

interface CapturedEvent {
  event: string;
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/** PostHog `before_send` hook: blocks content-bearing events, scrubs URLs. */
export function scrubEvent<T extends CapturedEvent>(event: T | null): T | null {
  if (!event || BLOCKED_EVENTS.has(event.event)) return null;
  for (const bag of [event.properties, event.$set, event.$set_once]) {
    if (!bag) continue;
    for (const key of URL_PROPERTIES) {
      if (key in bag) bag[key] = scrubUrl(bag[key]);
    }
  }
  return event;
}

type Capture = (name: string, properties: Record<string, SafeValue>) => void;

let capture: Capture | null = null;

/** Called once by the client instrumentation when PostHog is configured. */
export function setAnalyticsCapture(fn: Capture | null): void {
  capture = fn;
}

/** Records an event. A no-op when analytics is not configured. */
export function track(event: AnalyticsEvent): void {
  if (!capture) return;
  try {
    capture(
      event.name,
      safeProperties("properties" in event ? event.properties : {}),
    );
  } catch {
    // Analytics must never break the product.
  }
}
