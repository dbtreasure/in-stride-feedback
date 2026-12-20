import {
  ACCESS_COOKIE,
  ACCESS_COOKIE_MAX_AGE_SECONDS,
  accessToken,
  getAccessConfig,
  isCorrectCode,
} from "@/lib/access/gate";
import { personaCookie } from "@/lib/access/persona-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(status: number, code: string, message: string): Response {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** Exchanges the demo access code for a session cookie. */
export async function POST(request: Request): Promise<Response> {
  const config = getAccessConfig(process.env);

  if (config.mode === "open") {
    return new Response(null, { status: 204 });
  }
  if (config.mode === "locked") {
    return json(
      503,
      "access_locked",
      "This demo is locked because no access code is configured on the server.",
    );
  }

  const body: unknown = await request.json().catch(() => null);
  const submitted =
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    typeof body.code === "string"
      ? body.code.slice(0, 512)
      : "";

  if (!isCorrectCode(config, submitted)) {
    // Slow down guessing a little; the code's length does the real work.
    await new Promise((resolve) => setTimeout(resolve, 750));
    return json(401, "unauthorized", "That access code is not correct.");
  }

  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  const headers = new Headers({ "Cache-Control": "no-store" });
  headers.append(
    "Set-Cookie",
    `${ACCESS_COOKIE}=${accessToken(config.code)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ACCESS_COOKIE_MAX_AGE_SECONDS}${secure}`,
  );
  // A visitor starts as the attorney, in Esquire, and switches from there.
  const persona = personaCookie(config, "attorney", process.env);
  if (persona) headers.append("Set-Cookie", persona);
  return new Response(null, { status: 204, headers });
}
