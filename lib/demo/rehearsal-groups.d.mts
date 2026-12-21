type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
type Env = Readonly<Record<string, string | undefined>>;

/** Rehearsal only: never evidence of grouping. See rehearsal-groups.mjs. */
export const REHEARSAL_GROUPS: readonly { title: string; references: string[] }[];
export function seedRehearsalGroups(client: Client, env: Env): Promise<void>;
