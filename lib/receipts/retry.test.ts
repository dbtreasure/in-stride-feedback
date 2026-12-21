import { expect, it } from "vitest";
import { canRetryReceipt } from "./retry";

it("bounds manual receipt retries by the first send, falling back to creation for older jobs", () => {
  const createdAt = new Date("2026-12-01T00:00:00Z");
  const now = new Date("2026-12-20T12:00:00Z");
  const eligible = (payload: Record<string, unknown>) => canRetryReceipt({ createdAt, payload }, now);

  expect(eligible({ firstSendAt: null })).toBe(true);
  expect(eligible({ firstSendAt: "2026-12-19T13:00:00Z" })).toBe(true);
  expect(eligible({ firstSendAt: "2026-12-19T12:00:00Z" })).toBe(false);
  expect(eligible({ firstSendAt: "invalid" })).toBe(false);
  expect(eligible({})).toBe(false);
});
