import { describe, expect, it } from "vitest";
import {
  CARD_RECEIPT_STATES,
  receiptStateDetail,
  receiptStateLabel,
  type CardReceipt,
} from "./view";

const receipt = (overrides: Partial<CardReceipt>): CardReceipt => ({
  state: "queued",
  notSentReason: null,
  failedAttempts: 0,
  maxAttempts: 5,
  error: null,
  ...overrides,
});

describe("what the triage card says about a receipt", () => {
  it("names each state as the spec does", () => {
    expect(CARD_RECEIPT_STATES.map(receiptStateLabel)).toEqual([
      "No receipt",
      "Queued",
      "Accepted by provider",
      "Delivered to mail server",
      "Bounced",
      "Failed",
      "Not sent",
    ]);
  });

  it("never says the email reached an inbox, was opened or was read", () => {
    const everything = [
      ...CARD_RECEIPT_STATES.map((state) => receipt({ state })),
      receipt({ state: "queued", failedAttempts: 2, error: "The provider is down." }),
      receipt({ state: "not_sent", notSentReason: "no_test_inbox" }),
      receipt({ state: "not_sent", notSentReason: "no_inbound_address" }),
    ]
      .map((each) => `${receiptStateLabel(each.state)} ${receiptStateDetail(each)}`)
      .join("\n")
      .toLowerCase();
    expect(everything).not.toMatch(/reached|\bread\b|opened|(in|to) (an|the|their|your) inbox|their inbox/);
  });

  it("says plainly when nothing was sent and why", () => {
    expect(receiptStateDetail(receipt({ state: "not_sent", notSentReason: "no_test_inbox" }))).toBe(
      "No test inbox is configured, so no receipt was sent.",
    );
    expect(
      receiptStateDetail(receipt({ state: "not_sent", notSentReason: "no_inbound_address" })),
    ).toBe("No address for follow-up email is configured, so no receipt was sent.");
    expect(receiptStateDetail(receipt({ state: "failed", failedAttempts: 5 }))).toBe(
      "The receipt could not be handed to the email provider in 5 attempts. Nothing was sent.",
    );
  });

  it("says a delivery is only as far as the mail server, and an acceptance is not a delivery", () => {
    expect(receiptStateDetail(receipt({ state: "accepted" }))).toContain(
      "has not confirmed delivery",
    );
    expect(receiptStateDetail(receipt({ state: "delivered" }))).toContain(
      "whether anyone has seen it is not known",
    );
  });
});
