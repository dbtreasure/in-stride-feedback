import { describe, expect, it } from "vitest";
import {
  ACCESS_COOKIE,
  accessToken,
  decideAccess,
  getAccessConfig,
  isCorrectCode,
  readCookie,
} from "./gate";

const CODE = "correct-horse-battery-staple";

describe("access gate", () => {
  it("fails closed when a deployed or production build has no code", () => {
    expect(getAccessConfig({ NODE_ENV: "production" })).toEqual({
      mode: "locked",
      reason: "missing",
    });
    expect(getAccessConfig({})).toMatchObject({ mode: "locked" });
    // Even a development-mode process is locked if it is running on Vercel.
    expect(
      getAccessConfig({ NODE_ENV: "development", VERCEL: "1" }),
    ).toMatchObject({ mode: "locked" });
  });

  it("fails closed when the code is too short to be worth guessing against", () => {
    for (const NODE_ENV of ["production", "development"]) {
      expect(getAccessConfig({ NODE_ENV, DEMO_ACCESS_CODE: "hunter2" })).toEqual({
        mode: "locked",
        reason: "too_short",
      });
    }
  });

  it("is open only for local development with no code set", () => {
    expect(getAccessConfig({ NODE_ENV: "development" })).toEqual({ mode: "open" });
    expect(decideAccess({ mode: "open" }, undefined)).toBe("granted");
  });

  it("requires the code whenever one is set, in any environment", () => {
    for (const NODE_ENV of ["production", "development"]) {
      const config = getAccessConfig({ NODE_ENV, DEMO_ACCESS_CODE: ` ${CODE} ` });
      expect(config).toEqual({ mode: "code", code: CODE });
      expect(decideAccess(config, undefined)).toBe("denied");
      expect(decideAccess(config, "")).toBe("denied");
      expect(decideAccess(config, "f".repeat(64))).toBe("denied");
      expect(decideAccess(config, accessToken(CODE))).toBe("granted");
    }
  });

  it("never grants access while locked, whatever cookie is presented", () => {
    const locked = getAccessConfig({ NODE_ENV: "production" });
    expect(decideAccess(locked, accessToken(CODE))).toBe("locked");
    expect(isCorrectCode(locked, CODE)).toBe(false);
    expect(isCorrectCode(locked, "")).toBe(false);
  });

  it("invalidates old cookies when the code changes", () => {
    const config = getAccessConfig({ DEMO_ACCESS_CODE: `${CODE}-rotated` });
    expect(decideAccess(config, accessToken(CODE))).toBe("denied");
  });

  it("checks submitted codes exactly", () => {
    const config = getAccessConfig({ DEMO_ACCESS_CODE: CODE });
    expect(isCorrectCode(config, CODE)).toBe(true);
    expect(isCorrectCode(config, `${CODE}\n`)).toBe(true);
    expect(isCorrectCode(config, CODE.toUpperCase())).toBe(false);
    expect(isCorrectCode(config, CODE.slice(0, -1))).toBe(false);
    expect(isCorrectCode(config, "")).toBe(false);
  });

  it("does not put the code itself in the cookie", () => {
    expect(accessToken(CODE)).toMatch(/^[0-9a-f]{64}$/);
    expect(accessToken(CODE)).not.toContain(CODE);
  });

  it("reads a named cookie from a Cookie header", () => {
    const header = `other=1; ${ACCESS_COOKIE}=abc=def; last=2`;
    expect(readCookie(header, ACCESS_COOKIE)).toBe("abc=def");
    expect(readCookie(header, "missing")).toBeUndefined();
    expect(readCookie(null, ACCESS_COOKIE)).toBeUndefined();
  });
});
