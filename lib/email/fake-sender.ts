// The controllable stand-in for the email provider. It is only ever used in
// fake provider mode (see lib/ai/provider-mode.ts) or by a test. It makes no
// network call and sends no email: it records what it was asked to send.
import type { EmailAccepted, EmailMessage, EmailSender } from "./sender";

/** One scripted answer. Steps are used in order, one per call. */
export interface FakeEmailStep {
  /** Throw instead of accepting, as a provider outage would. */
  fail?: boolean;
}

export interface FakeSentEmail extends EmailMessage {
  providerEmailId: string;
}

// Kept on globalThis so every route in the server process shares one fake.
const state = globalThis as typeof globalThis & {
  __fakeEmailSender?: {
    script: FakeEmailStep[];
    fallback: FakeEmailStep;
    sent: FakeSentEmail[];
    counter: number;
  };
};

function current() {
  state.__fakeEmailSender ??= { script: [], fallback: {}, sent: [], counter: 0 };
  return state.__fakeEmailSender;
}

export const fakeEmailControl = {
  /**
   * Replaces the script, and what every call answers once the script is used
   * up. With neither, every call is accepted.
   */
  setScript(steps: FakeEmailStep[], fallback: FakeEmailStep = {}): void {
    const fake = current();
    fake.script = [...steps];
    fake.fallback = fallback;
  },
  /** Every email accepted so far, oldest first. */
  sent(): FakeSentEmail[] {
    return current().sent.map((email) => ({ ...email }));
  },
  /** Back to accepting everything, with nothing recorded. */
  reset(): void {
    const fake = current();
    fake.script = [];
    fake.fallback = {};
    fake.sent = [];
  },
};

export const fakeEmailSender: EmailSender = {
  async send(message: EmailMessage): Promise<EmailAccepted> {
    const fake = current();
    const step = fake.script.shift() ?? fake.fallback;
    if (step.fail) throw new Error("Fake email provider: scripted failure.");
    // A repeated idempotency key is the same email: nothing more is sent.
    const before = fake.sent.find((email) => email.idempotencyKey === message.idempotencyKey);
    if (before) return { providerEmailId: before.providerEmailId };
    fake.counter += 1;
    const providerEmailId = `fake-email-${Date.now().toString(36)}-${fake.counter}`;
    fake.sent.push({ ...message, providerEmailId });
    return { providerEmailId };
  },
};
