export function seedDemoData(
  client: { query: (text: string, values?: unknown[]) => Promise<unknown> },
  env: Readonly<Record<string, string | undefined>>,
): Promise<void>;
