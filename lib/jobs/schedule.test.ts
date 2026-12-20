import { describe, expect, it } from "vitest";
import {
  FIRST_RETRY_WAIT_MS,
  MAX_ATTEMPTS,
  afterFailedAttempt,
  isDue,
} from "./schedule";

const now = new Date("2026-12-20T10:00:00.000Z");
const secondsLater = (seconds: number) => new Date(now.getTime() + seconds * 1000);

describe("job retry schedule", () => {
  it("allows five attempts and first waits thirty seconds", () => {
    expect(MAX_ATTEMPTS).toBe(5);
    expect(FIRST_RETRY_WAIT_MS).toBe(30_000);
  });

  it("retries thirty seconds after the first failed attempt", () => {
    expect(afterFailedAttempt(1, now)).toEqual({
      state: "retrying",
      runAt: secondsLater(30),
    });
  });

  it("doubles the wait after each further failed attempt", () => {
    expect(afterFailedAttempt(2, now)).toEqual({ state: "retrying", runAt: secondsLater(60) });
    expect(afterFailedAttempt(3, now)).toEqual({ state: "retrying", runAt: secondsLater(120) });
    expect(afterFailedAttempt(4, now)).toEqual({ state: "retrying", runAt: secondsLater(240) });
  });

  it("fails for good after the fifth failed attempt", () => {
    expect(afterFailedAttempt(5, now)).toEqual({ state: "failed" });
    expect(afterFailedAttempt(6, now)).toEqual({ state: "failed" });
  });

  it("rejects an attempt count that cannot have failed", () => {
    expect(() => afterFailedAttempt(0, now)).toThrow(RangeError);
    expect(() => afterFailedAttempt(1.5, now)).toThrow(RangeError);
  });
});

describe("whether a job is due", () => {
  it("is due once its run time has arrived", () => {
    expect(isDue({ state: "pending", runAt: now }, now)).toBe(true);
    expect(isDue({ state: "retrying", runAt: secondsLater(-1) }, now)).toBe(true);
  });

  it("is not due before its run time", () => {
    expect(isDue({ state: "retrying", runAt: secondsLater(1) }, now)).toBe(false);
  });

  it("is never due while running, done or failed", () => {
    for (const state of ["running", "done", "failed"] as const) {
      expect(isDue({ state, runAt: secondsLater(-60) }, now)).toBe(false);
    }
  });
});
