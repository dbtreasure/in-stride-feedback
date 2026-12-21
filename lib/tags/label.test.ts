import { describe, expect, it } from "vitest";
import { MAX_TAG_LABEL_CHARS, normalizeTagLabel, staffTagId, tagLabelKey } from "./label";

describe("a tag label typed by staff", () => {
  it("is trimmed and has its inner whitespace collapsed", () => {
    expect(normalizeTagLabel("  Billing \t\n dispute  ")).toBe("Billing dispute");
    expect(normalizeTagLabel("Citations")).toBe("Citations");
  });

  it("is refused when empty, too long, not text, or carrying control or invisible characters", () => {
    expect(normalizeTagLabel("")).toBeNull();
    expect(normalizeTagLabel(" \n\t ")).toBeNull();
    expect(normalizeTagLabel(42)).toBeNull();
    expect(normalizeTagLabel(null)).toBeNull();
    expect(normalizeTagLabel(["Billing"])).toBeNull();
    expect(normalizeTagLabel("Bill\u0000ing")).toBeNull();
    expect(normalizeTagLabel("Bill\u001bing")).toBeNull();
    expect(normalizeTagLabel("Bill\u007fing")).toBeNull();
    expect(normalizeTagLabel("Bill\u200bing")).toBeNull();
    expect(normalizeTagLabel("Bill\u202eing")).toBeNull();
    expect(normalizeTagLabel("Bill\ud800ing")).toBeNull();
    expect(MAX_TAG_LABEL_CHARS).toBe(40);
    expect(normalizeTagLabel("a".repeat(40))).toBe("a".repeat(40));
    expect(normalizeTagLabel("a".repeat(41))).toBeNull();
    // The limit applies after tidying, so padding does not count.
    expect(normalizeTagLabel(`  ${"a".repeat(20)}   ${"b".repeat(19)}  `)).toHaveLength(40);
  });

  it("keeps markup as the plain text it is", () => {
    expect(normalizeTagLabel("<b>Fees</b> & costs")).toBe("<b>Fees</b> & costs");
  });

  it("matches another label whatever the case", () => {
    expect(tagLabelKey("Billing Dispute")).toBe(tagLabelKey("billing dispute"));
    expect(tagLabelKey("ÉCOLE")).toBe(tagLabelKey("école"));
    expect(tagLabelKey("Billing")).not.toBe(tagLabelKey("Billings"));
  });

  it("gets an id that reads like the label, is the same for every spelling of it, and differs between labels", () => {
    expect(staffTagId("Billing dispute")).toMatch(/^staff_billing_dispute_[0-9a-f]{12}$/);
    expect(staffTagId("BILLING DISPUTE")).toBe(staffTagId("Billing dispute"));
    // Different labels that slug alike still get different ids.
    expect(staffTagId("billing-dispute")).not.toBe(staffTagId("billing dispute"));
    expect(staffTagId("billing-dispute")).toMatch(/^staff_billing_dispute_[0-9a-f]{12}$/);
    // Nothing sluggable: still a valid, stable id.
    expect(staffTagId("§§")).toMatch(/^staff_[0-9a-f]{12}$/);
    expect(staffTagId("日本語")).not.toBe(staffTagId("§§"));
    expect(staffTagId("a".repeat(40)).length).toBeLessThanOrEqual(100);
  });
});
