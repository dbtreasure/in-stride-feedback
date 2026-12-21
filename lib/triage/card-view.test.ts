import { describe, expect, it } from "vitest";
import {
  NO_COMMENT_LABEL,
  authorshipLabel,
  commentLabel,
  createdLabel,
  customerLabel,
  firmLabel,
  ratingLabel,
  roleLabel,
  triggerOutcomeLabel,
  whyEsquireAsked,
} from "./card-view";

describe("triage card wording", () => {
  it("names each rating as the attorney saw it", () => {
    expect(ratingLabel("terrible")).toBe("Terrible");
    expect(ratingLabel("not_good")).toBe("Not good");
    expect(ratingLabel("fine")).toBe("Fine");
    expect(ratingLabel("great")).toBe("Great");
  });

  it("says so when a report has no rating", () => {
    expect(ratingLabel(null)).toBe("No rating");
  });

  it("names the customer and firm, or says the report is attributed to nobody", () => {
    expect(customerLabel("Maya Chen")).toBe("Maya Chen");
    expect(firmLabel("Northline Legal")).toBe("Northline Legal");
    expect(customerLabel(null)).toBe("Not attributed");
    expect(firmLabel(null)).toBe("No firm");
  });

  it("says who supplied the comment's wording", () => {
    expect(authorshipLabel("accepted")).toBe("Suggested by Esquire, sent unchanged");
    expect(authorshipLabel("edited")).toBe("Suggested by Esquire, edited by the attorney");
    expect(authorshipLabel("written")).toBe("Written by the attorney");
  });

  it("has no authorship wording when there is no comment", () => {
    expect(authorshipLabel(null)).toBeNull();
    expect(authorshipLabel(null, { source: "email", unknownSender: true })).toBeNull();
  });

  it("never credits an attorney with an unknown sender's email", () => {
    const unknown = authorshipLabel("written", { source: "email", unknownSender: true });
    expect(unknown).toBe("Written by the email sender");
    expect(unknown).not.toMatch(/attorney/i);
    expect(authorshipLabel("written", { source: "email", unknownSender: false })).toBe(
      "Written by the attorney, by email",
    );
    expect(authorshipLabel("written", { source: "form", unknownSender: false })).toBe(
      "Written by the attorney",
    );
  });

  it("reads a rating without a comment as no comment, never blank", () => {
    expect(NO_COMMENT_LABEL).toBe("No comment");
    expect(commentLabel(null)).toBe("No comment");
    expect(commentLabel("Two exhibits were skipped.")).toBe("Two exhibits were skipped.");
  });

  it("describes each recorded trigger outcome in plain words", () => {
    expect(triggerOutcomeLabel("complete_work")).toBe("Esquire delivered complete work");
    expect(triggerOutcomeLabel("incomplete_work")).toBe(
      "Esquire delivered work that looked incomplete",
    );
    expect(triggerOutcomeLabel("correction_begun")).toBe("Esquire began a correction");
    expect(triggerOutcomeLabel("complaint")).toBe("The attorney complained");
    expect(triggerOutcomeLabel("none")).toBe("Nothing called for a prompt");
  });

  it("explains a report that no feedback prompt led to", () => {
    expect(whyEsquireAsked(null)).toEqual({
      outcome: null,
      reason: "Esquire did not ask. The attorney sent this report unprompted.",
    });
  });

  it("gives the recorded outcome and reason for a prompted report", () => {
    expect(
      whyEsquireAsked({
        outcome: "complaint",
        reason: "The attorney asked why the amendment was missing.",
      }),
    ).toEqual({
      outcome: "The attorney complained",
      reason: "The attorney asked why the amendment was missing.",
    });
  });

  it("names the speakers in the conversation excerpt", () => {
    expect(roleLabel("user")).toBe("Attorney");
    expect(roleLabel("assistant")).toBe("Esquire");
  });

  it("writes the created time in UTC", () => {
    expect(createdLabel("2026-12-20T10:05:00.000Z")).toBe("20 Dec 2026, 10:05 UTC");
    expect(createdLabel("2026-03-01T23:30:00-05:00")).toBe("2 Mar 2026, 04:30 UTC");
    expect(createdLabel("not a time")).toBe("Time unknown");
  });
});
