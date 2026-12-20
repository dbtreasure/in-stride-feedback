import type { PersonaRole } from "../db/schema";

export interface DemoFirm {
  id: string;
  name: string;
  monthlyRecurringRevenueCents: number;
}

export interface DemoAttorney {
  id: string;
  firmId: string;
  name: string;
  email: string;
}

export type PersonaId = "attorney" | "triager" | "product_owner";

export interface DemoPersona {
  id: PersonaId;
  role: PersonaRole;
  name: string;
  attorneyId: string | null;
}

type Env = Readonly<Record<string, string | undefined>>;

export const DEMO_FIRMS: readonly DemoFirm[];
export const DEMO_ATTORNEY_ID: string;
export const DEMO_PERSONAS: readonly DemoPersona[];
export function demoAttorneyEmail(env: Env): string;
export function demoAttorneys(env: Env): DemoAttorney[];
