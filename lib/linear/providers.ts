// Server only. Chooses the Linear adapter from the provider mode.
import { getProviderMode } from "@/lib/ai/provider-mode";
import { ProvidersRefusedError } from "@/lib/ai/providers";
import { getLinearConfig, missingLinearSettings } from "./config";
import type { LinearPort } from "./port";

export class MissingLinearConfigError extends Error {
  constructor(missing: readonly string[]) {
    // Names only, never values.
    super(`Linear is not configured on the server: ${missing.join(", ")} missing or malformed.`);
    this.name = "MissingLinearConfigError";
  }
}

type Env = Readonly<Record<string, string | undefined>>;

/** Whether issues can be created at all from this server, without building an adapter. */
export function linearAvailability(env: Env): "available" | "not_configured" | "refused" {
  const mode = getProviderMode(env);
  if (mode.mode === "refused") return "refused";
  if (mode.mode === "fake") return "available";
  return getLinearConfig(env) ? "available" : "not_configured";
}

/** Throws when providers are refused or the real one is not completely configured. */
export async function getLinear(env: Env): Promise<LinearPort> {
  const mode = getProviderMode(env);
  if (mode.mode === "refused") throw new ProvidersRefusedError(mode.reason);
  if (mode.mode === "fake") {
    return (await import("./fake-linear")).fakeLinear;
  }
  const config = getLinearConfig(env);
  if (!config) throw new MissingLinearConfigError(missingLinearSettings(env));
  return (await import("./linear-api")).createLinearApi(config);
}
