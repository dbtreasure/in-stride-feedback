import { ACCESS_COOKIE_MAX_AGE_SECONDS, getAccessConfig, type AccessConfig } from "./gate";
import {
  PERSONA_COOKIE,
  findPersona,
  gateRefusal,
  getVisitor,
  personaToken,
  type PersonaId,
} from "./persona";

type Env = Readonly<Record<string, string | undefined>>;

/** The Set-Cookie value that makes the visitor a persona, or null while locked. */
export function personaCookie(
  config: AccessConfig,
  id: PersonaId,
  env: Env,
): string | null {
  const token = personaToken(config, id);
  if (token === null) return null;
  const secure = env.NODE_ENV === "production" ? "; Secure" : "";
  return `${PERSONA_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ACCESS_COOKIE_MAX_AGE_SECONDS}${secure}`;
}

/**
 * Builds the persona switcher's handler. The top bar posts a plain form here;
 * the answer sets the signed cookie and redirects to that persona's home.
 *
 * Anyone past the access gate may take any persona (docs/adr/0001), so the
 * only checks are the gate and that the persona exists.
 */
export function createPersonaHandler(deps: { env: Env }) {
  return async function POST(request: Request): Promise<Response> {
    // Any persona, or none yet, may switch: only the gate is checked.
    const refused = gateRefusal(getVisitor(deps.env, request).access);
    if (refused) return refused;

    const form = await request.formData().catch(() => null);
    const persona = findPersona(form?.get("persona"));
    const cookie =
      persona && personaCookie(getAccessConfig(deps.env), persona.id, deps.env);
    if (!persona || !cookie) {
      return Response.json(
        { error: { code: "invalid_request", message: "Choose one of the demo personas." } },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    return new Response(null, {
      status: 303,
      headers: {
        Location: persona.home,
        "Cache-Control": "no-store",
        "Set-Cookie": cookie,
      },
    });
  };
}
