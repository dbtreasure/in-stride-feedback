export const E2E_PORT: number;
export const E2E_BASE_URL: string;
export const E2E_DATABASE_NAME: string;
export const E2E_ACCESS_CODE: string;
export function localDatabaseUrl(name: string): string;
export function e2eDatabaseUrl(): string;
export function maintenanceDatabaseUrl(): string;
