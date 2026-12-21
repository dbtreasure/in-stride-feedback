import { describe, expect, it } from "vitest";
import {
  cardJob,
  cardJobState,
  jobStateDetail,
  jobStateLabel,
  reviewProgress,
  sameTagName,
  suggestionStatusLabel,
  tagProvenance,
  tidyTagName,
  type CardJob,
} from "./view";

const runAt = new Date("2026-12-20T10:00:30.000Z");
const stored = { id: "job-1", runAt, lastError: null };

describe("the job state a triage card shows", () => {
  it("shows the four states by name", () => {
    expect(jobStateLabel("pending")).toBe("Pending");
    expect(jobStateLabel("retrying")).toBe("Retrying");
    expect(jobStateLabel("failed")).toBe("Failed");
    expect(jobStateLabel("done")).toBe("Done");
  });

  it("shows a first attempt in progress as pending and a later one as retrying", () => {
    expect(cardJobState({ state: "pending", attempts: 0 })).toBe("pending");
    expect(cardJobState({ state: "running", attempts: 1 })).toBe("pending");
    expect(cardJobState({ state: "running", attempts: 2 })).toBe("retrying");
    expect(cardJobState({ state: "retrying", attempts: 1 })).toBe("retrying");
    expect(cardJobState({ state: "failed", attempts: 5 })).toBe("failed");
    expect(cardJobState({ state: "done", attempts: 3 })).toBe("done");
  });

  it("says when the next attempt is only while the job waits to retry", () => {
    expect(cardJob({ ...stored, state: "retrying", attempts: 2, lastError: "Down." })).toEqual({
      id: "job-1",
      state: "retrying",
      attempts: 2,
      maxAttempts: 5,
      nextAttemptAt: "2026-12-20T10:00:30.000Z",
      error: "Down.",
    });
    expect(cardJob({ ...stored, state: "failed", attempts: 5, lastError: "Down." })).toMatchObject({
      state: "failed",
      nextAttemptAt: null,
      error: "Down.",
    });
    expect(cardJob({ ...stored, state: "pending", attempts: 0 }).nextAttemptAt).toBeNull();
  });

  it("tells the triager the report can be tagged by hand in every state short of done", () => {
    const job = cardJob({ ...stored, state: "retrying", attempts: 2 });
    expect(jobStateDetail(null)).toContain("Tag it by hand");
    expect(jobStateDetail({ ...job, state: "pending" })).toContain("by hand");
    expect(jobStateDetail(job)).toBe(
      "Attempt 2 of 5 did not succeed. It is tried again when the Inbox is next used after the wait. You can tag the report by hand meanwhile.",
    );
    expect(jobStateDetail({ ...job, state: "failed" })).toBe(
      "All 5 attempts failed. Retry it, or tag the report by hand.",
    );
    expect(jobStateDetail({ ...job, state: "done" })).toContain("until you approve it");
  });
});

describe("who put a tag on a report", () => {
  it("tells an approved AI proposal from a tag added by hand", () => {
    const tag = { id: "praise", label: "Praise", addedBy: "Tomas Reyes" };
    expect(tagProvenance({ ...tag, origin: "proposal" })).toBe("Proposed by AI, approved by Tomas Reyes");
    expect(tagProvenance({ ...tag, origin: "manual" })).toBe("Added by Tomas Reyes");
  });
});

describe("review progress beside the tags", () => {
  const job = (state: CardJob["state"]): CardJob => ({
    id: "j",
    state,
    attempts: 1,
    maxAttempts: 5,
    nextAttemptAt: null,
    error: null,
  });

  it("words the job as what it is about, never a bare Done", () => {
    expect(suggestionStatusLabel(job("pending"))).toBe("Suggesting…");
    expect(suggestionStatusLabel(job("retrying"))).toBe("Retrying suggestions");
    expect(suggestionStatusLabel(job("failed"))).toBe("Suggestions failed");
    expect(suggestionStatusLabel(job("done"))).toBe("Suggestions ready");
    expect(suggestionStatusLabel(null)).toBe("No AI suggestions");
  });

  it("counts what waits for a person apart from what is confirmed", () => {
    expect(reviewProgress({ proposals: 2, tags: 1 })).toBe("2 suggestions awaiting review · 1 tag confirmed");
    expect(reviewProgress({ proposals: 1, tags: 0 })).toBe("1 suggestion awaiting review · No tags confirmed");
    expect(reviewProgress({ proposals: 0, tags: 2 })).toBe("Nothing awaiting review · 2 tags confirmed");
  });

  it("matches a typed tag name whatever its case and spacing", () => {
    expect(sameTagName("  word   Export ", "Word export")).toBe(true);
    expect(sameTagName("Word", "Word export")).toBe(false);
    expect(tidyTagName("  Billing   question ")).toBe("Billing question");
  });
});
