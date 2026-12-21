// The controllable stand-in for the provider's received-email API. It is only
// ever used in fake provider mode (see lib/ai/provider-mode.ts) or by a test.
// It makes no network call and receives no email: a test places a message in
// it, then sends the signed event that names it.
import type { EmailReader, ReceivedEmail } from "./reader";

// Kept on globalThis so every route in the server process shares one fake.
const state = globalThis as typeof globalThis & {
  __fakeEmailReader?: { received: Map<string, ReceivedEmail>; failNext: number; reads: string[] };
};

function current() {
  state.__fakeEmailReader ??= { received: new Map(), failNext: 0, reads: [] };
  return state.__fakeEmailReader;
}

export const fakeEmailReaderControl = {
  /** Places an email in the fake provider, as if it had been received. */
  receive(email: ReceivedEmail): void {
    current().received.set(email.emailId, { ...email });
  },
  /** Makes the next `count` reads throw, as a provider outage would. */
  failNext(count: number): void {
    current().failNext = count;
  },
  /** The ids asked for so far, oldest first. */
  reads(): string[] {
    return [...current().reads];
  },
  /** Back to holding nothing and failing nothing. */
  reset(): void {
    const fake = current();
    fake.received.clear();
    fake.failNext = 0;
    fake.reads = [];
  },
};

export const fakeEmailReader: EmailReader = {
  async getReceivedEmail(emailId: string): Promise<ReceivedEmail | null> {
    const fake = current();
    fake.reads.push(emailId);
    if (fake.failNext > 0) {
      fake.failNext -= 1;
      throw new Error("Fake email provider: scripted failure.");
    }
    const email = fake.received.get(emailId);
    return email ? { ...email } : null;
  },
};
