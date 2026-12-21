import { describe, expect, it } from "vitest";
import { ACCESS_COOKIE, accessToken, getAccessConfig } from "./gate";
import {
  PERSONA_COOKIE,
  STAFF_ROLES,
  getVisitor,
  personaToken,
  readPersona,
  refusalFor,
} from "./persona";

const CODE = "correct-horse-battery-staple";
const config = getAccessConfig({ DEMO_ACCESS_CODE: CODE });
const env = { NODE_ENV: "production", DEMO_ACCESS_CODE: CODE };

function requestWith(cookies: Record<string, string>): Request {
  return new Request("http://localhost/anything", {
    headers: {
      cookie: Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    },
  });
}

describe("demo persona cookie", () => {
  it.each([
    ["attorney", "attorney", "/"],
    ["triager", "triager", "/inbox"],
    ["product_owner", "product_owner", "/kanban"],
  ] as const)("a signed %s cookie is read back as that persona", (id, role, home) => {
    const persona = readPersona(config, personaToken(config, id) ?? undefined);
    expect(persona).toMatchObject({ id, role, home });
  });

  it("only the attorney persona acts as an attorney", () => {
    const read = (id: "attorney" | "triager" | "product_owner") =>
      readPersona(config, personaToken(config, id) ?? undefined);
    expect(read("attorney")?.attorneyId).toMatch(/^[0-9a-f-]{36}$/);
    expect(read("triager")?.attorneyId).toBeNull();
    expect(read("product_owner")?.attorneyId).toBeNull();
  });

  it("treats a tampered, unsigned, foreign or missing cookie as no persona", () => {
    const attorney = personaToken(config, "attorney") as string;
    const signature = attorney.split(".")[1];
    const otherCode = getAccessConfig({ DEMO_ACCESS_CODE: "another-long-access-code" });
    for (const value of [
      undefined,
      "",
      "triager",
      "product_owner.",
      // The attorney's signature moved onto another persona.
      `product_owner.${signature}`,
      `triager.${signature}`,
      `${attorney}0`,
      `admin.${signature}`,
      // Signed under a different access code.
      personaToken(otherCode, "product_owner") as string,
    ]) {
      expect(readPersona(config, value)).toBeNull();
    }
  });

  it("gives nobody a persona while the app is locked", () => {
    const locked = getAccessConfig({ NODE_ENV: "production" });
    expect(personaToken(locked, "triager")).toBeNull();
    expect(readPersona(locked, personaToken(config, "triager") as string)).toBeNull();
  });

  it("works in local development with no access code", () => {
    const open = getAccessConfig({ NODE_ENV: "development" });
    const token = personaToken(open, "triager") as string;
    expect(readPersona(open, token)).toMatchObject({ role: "triager" });
    // A cookie from the open mode is worth nothing once a code is set.
    expect(readPersona(config, token)).toBeNull();
  });
});

describe("visitor and role check", () => {
  const access = { [ACCESS_COOKIE]: accessToken(CODE) };
  const as = (id: "attorney" | "triager" | "product_owner") =>
    getVisitor(env, requestWith({ ...access, [PERSONA_COOKIE]: personaToken(config, id) as string }));

  async function refusal(response: Response | null) {
    if (!response) return null;
    const body = (await response.json()) as { error: { code: string } };
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    return [response.status, body.error.code];
  }

  it("lets staff into what staff may use and refuses the attorney", async () => {
    expect(refusalFor(as("triager"), STAFF_ROLES)).toBeNull();
    expect(refusalFor(as("product_owner"), STAFF_ROLES)).toBeNull();
    expect(await refusal(refusalFor(as("attorney"), STAFF_ROLES))).toEqual([403, "forbidden"]);
  });

  it("keeps what only a product owner may do from the triager and the attorney", async () => {
    expect(refusalFor(as("product_owner"), ["product_owner"])).toBeNull();
    expect(await refusal(refusalFor(as("triager"), ["product_owner"]))).toEqual([403, "forbidden"]);
    expect(await refusal(refusalFor(as("attorney"), ["product_owner"]))).toEqual([403, "forbidden"]);
  });

  it("refuses a visitor with the access code but no persona", async () => {
    const visitor = getVisitor(env, requestWith(access));
    expect(visitor).toEqual({ access: "granted", persona: null });
    expect(await refusal(refusalFor(visitor, STAFF_ROLES))).toEqual([403, "forbidden"]);
  });

  it("puts the access gate first: a persona cookie without the access code is worth nothing", async () => {
    const visitor = getVisitor(
      env,
      requestWith({ [PERSONA_COOKIE]: personaToken(config, "product_owner") as string }),
    );
    expect(visitor).toEqual({ access: "denied", persona: null });
    expect(await refusal(refusalFor(visitor, STAFF_ROLES))).toEqual([401, "unauthorized"]);
  });

  it("stays locked when no access code is configured", async () => {
    const visitor = getVisitor({ NODE_ENV: "production" }, requestWith(access));
    expect(visitor).toEqual({ access: "locked", persona: null });
    expect(await refusal(refusalFor(visitor, STAFF_ROLES))).toEqual([503, "access_locked"]);
  });
});
