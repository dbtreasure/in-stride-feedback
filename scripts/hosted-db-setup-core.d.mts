type Env = Readonly<Record<string, string | undefined>>;

export interface SetupOptions {
  mode: "dry-run" | "apply" | "verify";
  confirmHost: string | undefined;
  urlEnv: string;
  withWordReports: boolean;
  allowLocalForTest: boolean;
}

export interface SetupTarget {
  raw: string;
  host: string;
  database: string;
  isLocal: boolean;
  sslmode: string | undefined;
  libpqCompat: boolean;
  secrets: string[];
}

export interface CheckedInMigration {
  tag: string;
  when: number;
  destructive: boolean;
}

export const MIGRATIONS_FOLDER: string;
export const DEVELOPMENT_DATABASE_NAME: string;
export const USAGE: string;
export class SetupRefusal extends Error {}
export function parseArgs(argv: readonly string[]): SetupOptions;
export function readTarget(env: Env, urlEnv: string): SetupTarget;
export function checkGuards(target: SetupTarget, options: SetupOptions): void;
export function clientConfig(target: SetupTarget): {
  connectionString: string;
  connectionTimeoutMillis: number;
  ssl?: { rejectUnauthorized: true };
};
export function scrub(text: string, secrets: readonly string[]): string;
export function checkedInMigrations(folder?: string): CheckedInMigration[];
export function main(
  argv: readonly string[],
  env: Env,
  io: { out: (line: string) => void; err: (line: string) => void },
): Promise<number>;
