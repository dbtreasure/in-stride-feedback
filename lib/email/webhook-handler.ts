// Server only. The email provider's webhook (docs/adr/0003): the one route
// outside the access gate. It acts on nothing without a valid provider
// signature, and no answer it gives has a body, so it can return no report
// data whatever is sent to it.
import type { Db } from "@/lib/db/client";
import { verifyResendWebhook } from "./resend-webhook";

/** A signed event from the provider: its type, and the data it carries. */
export interface EmailEvent {
  type: string;
  data: Readonly<Record<string, unknown>>;
}

/**
 * Handles one type of provider event. The provider repeats events, so what a
 * handler writes must be safe to repeat. Throwing answers 500, which asks the
 * provider to send the event again later.
 */
export type EmailEventHandler = (context: { db: Db; event: EmailEvent; now: Date }) => Promise<void>;

/** Handlers by the provider's event type, such as `email.delivered`. */
export type EmailEventHandlers = Readonly<Record<string, EmailEventHandler>>;

const MAX_BODY_BYTES = 256 * 1024;

const answer = (status: number) => new Response(null, { status });

function parseEvent(body: string): EmailEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { type, data } = parsed as { type?: unknown; data?: unknown };
  if (typeof type !== "string") return null;
  return {
    type,
    data: typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {},
  };
}

/**
 * Builds the webhook route.
 *
 * - 401: the signature is missing, wrong or too old, or no signing secret is
 *   configured. Nothing was read past the body and nothing was written.
 * - 204: the event was handled, or is of a type the app has no handler for.
 * - 400: signed, but not an event. 413: too large. 500: handling failed.
 */
export function createEmailWebhookHandler(deps: {
  getSecret: () => string | undefined;
  getDb: () => Db;
  handlers: EmailEventHandlers;
  /** For tests. The real time when left out. */
  now?: () => Date;
}): (request: Request) => Promise<Response> {
  return async (request) => {
    const now = deps.now?.() ?? new Date();
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return answer(413);
    const body = await request.text().catch(() => null);
    if (body === null) return answer(400);
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) return answer(413);

    if (!verifyResendWebhook({ secret: deps.getSecret(), headers: request.headers, body, now })) {
      return answer(401);
    }

    const event = parseEvent(body);
    if (!event) return answer(400);
    if (!Object.hasOwn(deps.handlers, event.type)) return answer(204);
    try {
      await deps.handlers[event.type]?.({ db: deps.getDb(), event, now });
      return answer(204);
    } catch (error) {
      console.error(`[email webhook] could not handle ${event.type}`, error);
      return answer(500);
    }
  };
}
