// Server only. The email settings, read from the environment. None of these
// may reach the browser.

type Env = Readonly<Record<string, string | undefined>>;

export interface EmailConfig {
  /**
   * The one address the app may ever send email to (TEST_INBOX_EMAIL), or
   * null when none is configured. Receipts go here whatever address an
   * attorney has.
   */
  testInbox: string | null;
  /**
   * The address attorneys write to (INBOUND_EMAIL_ADDRESS), which a receipt's
   * follow-up link opens an email to. Null when none is configured.
   */
  inboundAddress: string | null;
}

const ADDRESS_PATTERN = /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/;

function address(value: string | undefined): string | null {
  const trimmed = value?.trim().toLowerCase() ?? "";
  return ADDRESS_PATTERN.test(trimmed) ? trimmed : null;
}

export function getEmailConfig(env: Env): EmailConfig {
  return {
    testInbox: address(env.TEST_INBOX_EMAIL),
    inboundAddress: address(env.INBOUND_EMAIL_ADDRESS),
  };
}
