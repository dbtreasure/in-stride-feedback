// Server only. Chooses the adapter for each provider from the provider mode.
import type { Classifier } from "./classifier";
import type { Grouper } from "./grouper";
import { getProviderMode } from "./provider-mode";
import type { Tagger } from "./tagger";

export class ProvidersRefusedError extends Error {
  constructor(reason: string) {
    super(
      `PROVIDER_MODE is set to something this server must not run (${reason}). Remove it to use the real providers.`,
    );
    this.name = "ProvidersRefusedError";
  }
}

export class MissingProviderConfigError extends Error {
  constructor() {
    super("OPENAI_API_KEY is not set on the server.");
    this.name = "MissingProviderConfigError";
  }
}

type Env = Readonly<Record<string, string | undefined>>;

// A job can be the first request in a fresh process, without a chat route loaded.
async function prepareOpenAi(env: Env) {
  if (!env.OPENAI_API_KEY?.trim()) throw new MissingProviderConfigError();
  const { setTracingDisabled } = await import("@openai/agents");
  setTracingDisabled(true);
}

/** Throws when providers are refused or the real one is not configured. */
export async function getClassifier(env: Env): Promise<Classifier> {
  const mode = getProviderMode(env);
  if (mode.mode === "refused") throw new ProvidersRefusedError(mode.reason);
  if (mode.mode === "fake") {
    return (await import("./fake-classifier")).fakeClassifier;
  }
  await prepareOpenAi(env);
  return (await import("./openai-classifier")).openAiClassifier;
}

/** The tagging model. Throws when providers are refused or the real one is not configured. */
export async function getTagger(env: Env): Promise<Tagger> {
  const mode = getProviderMode(env);
  if (mode.mode === "refused") throw new ProvidersRefusedError(mode.reason);
  if (mode.mode === "fake") {
    return (await import("./fake-tagger")).fakeTagger;
  }
  await prepareOpenAi(env);
  return (await import("./openai-tagger")).openAiTagger;
}

/** The grouping model. Throws when providers are refused or the real one is not configured. */
export async function getGrouper(env: Env): Promise<Grouper> {
  const mode = getProviderMode(env);
  if (mode.mode === "refused") throw new ProvidersRefusedError(mode.reason);
  if (mode.mode === "fake") {
    return (await import("./fake-grouper")).fakeGrouper;
  }
  await prepareOpenAi(env);
  return (await import("./openai-grouper")).openAiGrouper;
}
