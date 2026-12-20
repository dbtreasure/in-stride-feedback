/**
 * Which adapters the app uses for outside providers.
 *
 * - `real`: the default. Calls the real services.
 * - `fake`: controllable stand-ins, for the automated browser checks only.
 * - `refused`: fake was requested somewhere it must never run. Nothing that
 *   needs a provider works; the app does not quietly fall back to either.
 *
 * Fake providers are refused on any Vercel deployment, and anywhere the
 * database is not on this machine, so a deployed app can never be switched
 * to them by a stray setting.
 */
export type ProviderMode =
  | { mode: "real" }
  | { mode: "fake" }
  | { mode: "refused"; reason: "deployed" | "remote_database" | "unknown_mode" };

type Env = Readonly<Record<string, string | undefined>>;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function databaseIsLocal(url: string | undefined): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url?.trim() ?? "").hostname);
  } catch {
    return false;
  }
}

export function getProviderMode(env: Env): ProviderMode {
  const requested = env.PROVIDER_MODE?.trim().toLowerCase() ?? "";
  if (requested === "" || requested === "real") return { mode: "real" };
  if (requested !== "fake") return { mode: "refused", reason: "unknown_mode" };
  if (env.VERCEL || env.VERCEL_ENV || env.VERCEL_URL) {
    return { mode: "refused", reason: "deployed" };
  }
  if (!databaseIsLocal(env.DATABASE_URL)) {
    return { mode: "refused", reason: "remote_database" };
  }
  return { mode: "fake" };
}
