export const E2E_PORT: number;
export const E2E_BASE_URL: string;
export const E2E_ACCESS_CODE: string;
export function databaseTarget(
  kind: "test" | "e2e",
  env?: Readonly<Record<string, string | undefined>>,
  checkout?: string,
): { name: string; url: string; maintenanceUrl: string };
export function e2eDatabaseUrl(): string;
export function maintenanceDatabaseUrl(): string;
export const E2E_TEST_INBOX: string;
export const E2E_INBOUND_ADDRESS: string;
export const E2E_WEBHOOK_SECRET: string;
