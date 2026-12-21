import type { ReportRating } from "../db/schema";

export interface WordReport {
  reference: string;
  submissionKey: string;
  attorneyId: string;
  rating: ReportRating;
  comment: string;
}

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
type Env = Readonly<Record<string, string | undefined>>;

export const WORD_REPORTS: readonly WordReport[];
export function seedWordReports(client: Client, env: Env): Promise<{ inserted: number }>;
