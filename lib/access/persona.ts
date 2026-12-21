import { createHmac, timingSafeEqual } from "node:crypto";
import type { PersonaRole } from "@/lib/db/schema";
import { DEMO_PERSONAS, type PersonaId } from "@/lib/demo/data.mjs";
import {
  ACCESS_COOKIE,
  decideAccess,
  getAccessConfig,
  readCookie,
  type AccessConfig,
  type AccessDecision,
} from "./gate";

/**
 * Demo personas and the role check (docs/adr/0001).
 *
 * The persona a visitor acts as lives in a signed cookie. The signature is
 * keyed by the shared access code rather than a secret of its own: anyone
 * holding the code may take any role, so a second secret would protect
 * nothing more, and this way changing the code also ends every persona. The
 * signature's job is narrower: a cookie the server did not issue, or one that
 * was edited, is no persona at all.
 */
export const PERSONA_COOKIE = "isf_persona";

export type { PersonaId };

export interface Persona {
  id: PersonaId;
  role: PersonaRole;
  name: string;
  /** The seeded attorney this persona acts as. Null for staff. */
  attorneyId: string | null;
  /** Where the switcher lands this persona. */
  home: string;
}

export const ROLE_HOME: Record<PersonaRole, string> = {
  attorney: "/",
  triager: "/inbox",
  product_owner: "/kanban",
};

export const ROLE_LABEL: Record<PersonaRole, string> = {
  attorney: "Attorney",
  triager: "Triager",
  product_owner: "Product owner",
};

/** The roles that may use In Stride. An attorney never may. */
export const STAFF_ROLES: readonly PersonaRole[] = ["triager", "product_owner"];

/** The three demo personas, in switcher order. */
export const PERSONAS: readonly Persona[] = DEMO_PERSONAS.map((persona) => ({
  ...persona,
  home: ROLE_HOME[persona.role],
}));

export function findPersona(id: unknown): Persona | null {
  return PERSONAS.find((persona) => persona.id === id) ?? null;
}

// Local development with no access code has nothing to keep out; this only
// keeps the cookie's shape the same. A locked app signs nothing.
const OPEN_MODE_KEY = "in-stride-feedback:open-development";

function signingKey(config: AccessConfig): string | null {
  if (config.mode === "code") return config.code;
  if (config.mode === "open") return OPEN_MODE_KEY;
  return null;
}

function sign(key: string, id: string): Buffer {
  return createHmac("sha256", key)
    .update(`in-stride-feedback:persona:v1:${id}`)
    .digest();
}

/** The cookie value for a persona, or null while the app is locked. */
export function personaToken(config: AccessConfig, id: PersonaId): string | null {
  const key = signingKey(config);
  return key === null ? null : `${id}.${sign(key, id).toString("hex")}`;
}

/** The persona a cookie value names, or null unless its signature holds. */
export function readPersona(
  config: AccessConfig,
  cookieValue: string | undefined,
): Persona | null {
  const key = signingKey(config);
  if (key === null || !cookieValue) return null;
  const separator = cookieValue.indexOf(".");
  if (separator < 0) return null;
  const persona = findPersona(cookieValue.slice(0, separator));
  if (!persona) return null;
  const given = Buffer.from(cookieValue.slice(separator + 1), "utf8");
  const expected = Buffer.from(sign(key, persona.id).toString("hex"), "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? persona
    : null;
}

/** Who is asking: whether they passed the access gate, and as which persona. */
export interface Visitor {
  access: AccessDecision;
  /** Always null unless access is granted. */
  persona: Persona | null;
}

type Env = Readonly<Record<string, string | undefined>>;

export function decideVisitor(
  env: Env,
  cookie: (name: string) => string | undefined,
): Visitor {
  const config = getAccessConfig(env);
  const access = decideAccess(config, cookie(ACCESS_COOKIE));
  return {
    access,
    persona: access === "granted" ? readPersona(config, cookie(PERSONA_COOKIE)) : null,
  };
}

export function getVisitor(env: Env, request: Request): Visitor {
  const header = request.headers.get("cookie");
  return decideVisitor(env, (name) => readCookie(header, name));
}

export function hasRole(
  visitor: Visitor,
  roles: readonly PersonaRole[],
): visitor is Visitor & { persona: Persona } {
  return (
    visitor.access === "granted" &&
    visitor.persona !== null &&
    roles.includes(visitor.persona.role)
  );
}

function refusal(status: number, code: string, message: string): Response {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** The response that turns away a visitor who has not passed the access gate, or null. */
export function gateRefusal(access: AccessDecision): Response | null {
  if (access === "locked") {
    return refusal(
      503,
      "access_locked",
      "This demo is locked because no access code is configured on the server.",
    );
  }
  if (access !== "granted") {
    return refusal(401, "unauthorized", "Enter the demo access code first.");
  }
  return null;
}

/**
 * The role check for routes and actions: null when the visitor holds one of
 * the roles, otherwise the response that refuses them. The access gate is
 * judged first, so someone without the code learns nothing about roles.
 */
export function refusalFor(
  visitor: Visitor,
  roles: readonly PersonaRole[],
): Response | null {
  const gate = gateRefusal(visitor.access);
  if (gate) return gate;
  if (!hasRole(visitor, roles)) {
    return refusal(
      403,
      "forbidden",
      "The persona you are acting as may not do this.",
    );
  }
  return null;
}
