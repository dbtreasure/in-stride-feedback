import { describe, expect, it } from "vitest";
import { ACCESS_COOKIE, accessToken } from "./gate";
import { getVisitor, PERSONA_COOKIE } from "./persona";
import { createPersonaHandler } from "./persona-handler";

const CODE = "correct-horse-battery-staple";
const env = { NODE_ENV: "production", DEMO_ACCESS_CODE: CODE };

function choose(persona: string | null, options: { access?: boolean; env?: typeof env | { NODE_ENV: string } } = {}) {
  const POST = createPersonaHandler({ env: options.env ?? env });
  return POST(
    new Request("http://localhost/api/persona", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...(options.access === false ? {} : { cookie: `${ACCESS_COOKIE}=${accessToken(CODE)}` }),
      },
      body: persona === null ? "" : new URLSearchParams({ persona }).toString(),
    }),
  );
}

/** The visitor the browser would be on its next request, given the cookie just set. */
function visitorAfter(response: Response) {
  const issued = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
  return getVisitor(
    env,
    new Request("http://localhost/", {
      headers: { cookie: `${ACCESS_COOKIE}=${accessToken(CODE)}; ${issued}` },
    }),
  );
}

describe("persona switcher", () => {
  it.each([
    ["attorney", "/"],
    ["triager", "/inbox"],
    ["product_owner", "/kanban"],
  ])("makes the visitor the %s and sends them to %s", async (persona, home) => {
    const response = await choose(persona);
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(home);
    expect(visitorAfter(response).persona).toMatchObject({ id: persona, role: persona });

    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(new RegExp(`^${PERSONA_COOKIE}=`));
    for (const attribute of ["HttpOnly", "SameSite=Lax", "Path=/", "Secure"]) {
      expect(cookie).toContain(attribute);
    }
  });

  it.each([["admin"], ["Triager"], [""], [null]])(
    "refuses an unknown persona (%s) and sets no cookie",
    async (persona) => {
      const response = await choose(persona);
      expect(response.status).toBe(400);
      expect(response.headers.get("Set-Cookie")).toBeNull();
    },
  );

  it("gives no persona to someone who has not passed the access gate", async () => {
    const response = await choose("product_owner", { access: false });
    expect(response.status).toBe(401);
    expect(response.headers.get("Set-Cookie")).toBeNull();
  });

  it("gives no persona while the app is locked", async () => {
    const response = await choose("product_owner", { env: { NODE_ENV: "production" } });
    expect(response.status).toBe(503);
    expect(response.headers.get("Set-Cookie")).toBeNull();
  });
});
