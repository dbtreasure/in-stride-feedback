import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/test/providers/route";

function post(): Request {
  return new Request("http://localhost/api/test/providers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ classifier: [{ outcome: "complete_work" }] }),
  });
}

describe("fake provider control channel", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does not exist when the providers are real", async () => {
    vi.stubEnv("PROVIDER_MODE", "");
    expect((await POST(post())).status).toBe(404);
  });

  it.each([
    ["on a deployment", { VERCEL: "1", DATABASE_URL: "postgres://u:p@127.0.0.1/db" }],
    ["with a remote database", { DATABASE_URL: "postgres://u:p@db.example.com/db" }],
  ])("does not exist %s even when fake mode is requested", async (_, env) => {
    vi.stubEnv("PROVIDER_MODE", "fake");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEMO_ACCESS_CODE", "");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect((await POST(post())).status).toBe(404);
  });
});
