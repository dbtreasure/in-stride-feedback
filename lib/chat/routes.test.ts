import { run } from "@openai/agents";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as chat } from "@/app/api/chat/route";
import { POST as prompts } from "@/app/api/prompts/route";
import { ACCESS_COOKIE, accessToken } from "@/lib/access/gate";
import { PERSONA_COOKIE, personaToken, type PersonaId } from "@/lib/access/persona";

vi.mock("@openai/agents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openai/agents")>()),
  run: vi.fn(),
}));

const code = "test-only-access-code";
const access = `${ACCESS_COOKIE}=${accessToken(code)}`;
function as(id: PersonaId) {
  return `${access}; ${PERSONA_COOKIE}=${personaToken({ mode: "code", code }, id)}`;
}

function post(path: string, cookie: string, body: unknown = {}) {
  return new Request(`http://localhost/api/${path}`, {
    method: "POST",
    headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("PROVIDER_MODE", "real");
  vi.stubEnv("DEMO_ACCESS_CODE", code);
  vi.stubEnv("OPENAI_API_KEY", "unused");
});
afterEach(() => vi.unstubAllEnvs());

describe.each([["chat", chat], ["prompts", prompts]] as const)("%s authorization", (path, send) => {
  it.each([
    ["no access code", "", 401, "unauthorized"],
    ["no persona", access, 403, "forbidden"],
    ["invalid persona", as("attorney") + "x", 403, "forbidden"],
    ["triager", as("triager"), 403, "forbidden"],
    ["product owner", as("product_owner"), 403, "forbidden"],
    ["attorney", as("attorney"), 400, "invalid_request"],
  ] as const)("checks the role before processing the request for %s", async (_, cookie, status, error) => {
    const response = await send(post(path, cookie));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code: error } });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refuses even a previously valid attorney when locked", async () => {
    vi.stubEnv("DEMO_ACCESS_CODE", "short");
    const response = await send(post(path, as("attorney")));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "access_locked" } });
  });
});

describe("free-form legal research", () => {
  it.each(["fake", "unknown"])("never calls OpenAI in %s mode even with a key", async (mode) => {
    vi.stubEnv("PROVIDER_MODE", mode);
    for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_URL"]) vi.stubEnv(key, undefined);
    vi.stubEnv("DATABASE_URL", "postgres://localhost/test");
    const response = await chat(post("chat", as("attorney"), {
      messages: [{ role: "user", content: "Review this fictional case." }],
    }));
    expect(run).not.toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "missing_config" } });
  });
});
