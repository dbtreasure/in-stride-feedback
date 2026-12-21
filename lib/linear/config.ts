// Server only. The Linear settings, read from the environment. None of these
// may reach the browser.

type Env = Readonly<Record<string, string | undefined>>;

/** Where issues go. The names are for wording only; Linear is addressed by the ids. */
export interface LinearDestination {
  teamName: string;
  projectName: string;
}

export interface LinearConfig extends LinearDestination {
  apiKey: string;
  teamId: string;
  projectId: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAME_PATTERN = /^[\w .&-]{1,60}$/;

function name(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? "";
  return NAME_PATTERN.test(trimmed) ? trimmed : fallback;
}

/** The team and project issues are created in, as the app words them. */
export function getLinearDestination(env: Env): LinearDestination {
  return {
    teamName: name(env.LINEAR_TEAM_NAME, "Core"),
    projectName: name(env.LINEAR_PROJECT_NAME, "in-stride-feedback"),
  };
}

/** The settings whose absence or malformation stops the real adapter from being built. */
export function missingLinearSettings(env: Env): string[] {
  return [
    env.LINEAR_API_KEY?.trim() ? "" : "LINEAR_API_KEY",
    UUID_PATTERN.test(env.LINEAR_TEAM_ID?.trim() ?? "") ? "" : "LINEAR_TEAM_ID",
    UUID_PATTERN.test(env.LINEAR_PROJECT_ID?.trim() ?? "") ? "" : "LINEAR_PROJECT_ID",
  ].filter(Boolean);
}

/**
 * The complete settings, or null when any is missing or malformed: the app
 * then creates nothing, rather than creating issues somewhere unintended.
 */
export function getLinearConfig(env: Env): LinearConfig | null {
  if (missingLinearSettings(env).length > 0) return null;
  return {
    apiKey: (env.LINEAR_API_KEY ?? "").trim(),
    teamId: (env.LINEAR_TEAM_ID ?? "").trim(),
    projectId: (env.LINEAR_PROJECT_ID ?? "").trim(),
    ...getLinearDestination(env),
  };
}
