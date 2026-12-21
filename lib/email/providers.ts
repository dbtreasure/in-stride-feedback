// Server only. Chooses the email adapter from the provider mode.
import { getProviderMode } from "@/lib/ai/provider-mode";
import { ProvidersRefusedError } from "@/lib/ai/providers";
import type { EmailReader } from "./reader";
import type { EmailSender } from "./sender";

export class MissingEmailConfigError extends Error {
  constructor() {
    super("RESEND_API_KEY is not set on the server.");
    this.name = "MissingEmailConfigError";
  }
}

type Env = Readonly<Record<string, string | undefined>>;

/** Throws when providers are refused or the real one is not configured. */
export async function getEmailSender(env: Env): Promise<EmailSender> {
  const mode = getProviderMode(env);
  if (mode.mode === "refused") throw new ProvidersRefusedError(mode.reason);
  if (mode.mode === "fake") {
    return (await import("./fake-sender")).fakeEmailSender;
  }
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) throw new MissingEmailConfigError();
  return (await import("./resend-sender")).createResendSender({ apiKey });
}

/** The adapter for reading received email. Throws as `getEmailSender` does. */
export async function getEmailReader(env: Env): Promise<EmailReader> {
  const mode = getProviderMode(env);
  if (mode.mode === "refused") throw new ProvidersRefusedError(mode.reason);
  if (mode.mode === "fake") {
    return (await import("./fake-reader")).fakeEmailReader;
  }
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) throw new MissingEmailConfigError();
  return (await import("./resend-reader")).createResendReader({ apiKey });
}
