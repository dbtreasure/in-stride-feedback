import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/access/route";
import { E2E_ACCESS_CODE } from "@/e2e/support/env.mjs";
import { readBookmark } from "./bookmark";
import { ACCESS_COOKIE, accessToken } from "./gate";
import { PERSONA_COOKIE } from "./persona";

// The browser checks' non-secret code with reserved characters, a space and
// a non-ASCII letter added, and the same thing as it is written in a bookmark.
const CODE = `${E2E_ACCESS_CODE} #&+%=é`;
const FRAGMENT = `#demoCode=${E2E_ACCESS_CODE}%20%23%26%2B%25%3D%C3%A9`;

/** What the access form sends for a bookmark: the decoded code, in the body. */
function submitBookmark(fragment: string): Promise<Response> {
  const bookmark = readBookmark(fragment);
  if (!bookmark.found || bookmark.code === null) throw new Error("no code in fragment");
  return POST(
    new Request("http://localhost/api/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: bookmark.code }),
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("demo bookmark at the access gate", () => {
  it("lets in a code with reserved characters and makes the visitor the attorney", async () => {
    vi.stubEnv("DEMO_ACCESS_CODE", CODE);
    const response = await submitBookmark(FRAGMENT);
    expect(response.status).toBe(204);
    const cookies = response.headers.getSetCookie();
    expect(cookies[0]).toContain(`${ACCESS_COOKIE}=${accessToken(CODE)};`);
    expect(cookies[1]).toMatch(new RegExp(`^${PERSONA_COOKIE}=attorney\\.`));
  });

  it("reads a plus in the bookmark as a plus: a space in its place is a wrong code, after the usual delay", async () => {
    vi.stubEnv("DEMO_ACCESS_CODE", CODE);
    vi.useFakeTimers();
    let settled = false;
    const pending = submitBookmark(FRAGMENT.replace("%2B", "%20")).then((response) => {
      settled = true;
      return response;
    });
    await vi.advanceTimersByTimeAsync(700);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    const response = await pending;
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.text()).not.toContain(E2E_ACCESS_CODE);
  });

  it("stays locked when no code is configured, whatever the bookmark carries", async () => {
    vi.stubEnv("DEMO_ACCESS_CODE", "");
    vi.stubEnv("NODE_ENV", "production");
    const response = await submitBookmark(FRAGMENT);
    expect(response.status).toBe(503);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.text()).not.toContain(E2E_ACCESS_CODE);
  });
});
