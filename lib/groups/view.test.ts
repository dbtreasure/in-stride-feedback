import { describe, expect, it } from "vitest";
import { countReports, countsLabel, initiallyExcluded, previewCounts, type ReviewRow } from "./view";

const row = (reference: string, firmId: string | null, state: ReviewRow["state"]): ReviewRow => ({
  reference,
  customerName: null,
  firmId,
  firmName: firmId,
  rating: "not_good",
  comment: null,
  state,
  reason: null,
  duplicateOf: null,
});

describe("counting reports", () => {
  it("counts every report, each firm once with its revenue once, and no firm for a report without one", () => {
    expect(
      countReports([
        { firmId: "a", monthlyRecurringRevenueCents: 50_000 },
        { firmId: "a", monthlyRecurringRevenueCents: 50_000 },
        { firmId: "b", monthlyRecurringRevenueCents: 1_200_000 },
        { firmId: null, monthlyRecurringRevenueCents: null },
      ]),
    ).toEqual({ reports: 4, firms: 2, monthlyRecurringRevenueCents: 1_250_000 });
    expect(countReports([])).toEqual({ reports: 0, firms: 0, monthlyRecurringRevenueCents: 0 });
  });
});

describe("previewing an approval", () => {
  const rows = [
    row("ESQ-00000001", "a", "member"),
    row("ESQ-00000002", "a", "proposed"),
    row("ESQ-00000003", "b", "proposed"),
    row("ESQ-00000004", "c", "held"),
  ];

  it("counts the reports in the group and every proposed or held report not excluded", () => {
    expect(previewCounts(rows, new Set())).toEqual({ reports: 4, firms: 3 });
    expect(previewCounts(rows, new Set(["ESQ-00000003", "ESQ-00000004"]))).toEqual({
      reports: 2,
      firms: 1,
    });
    // A report already in the group cannot be excluded by the checkbox.
    expect(previewCounts(rows, new Set(["ESQ-00000001"]))).toEqual({ reports: 4, firms: 3 });
  });

  it("starts with the held reports excluded", () => {
    expect(initiallyExcluded(rows)).toEqual(["ESQ-00000004"]);
  });

  it("words the counts with singulars", () => {
    expect(countsLabel({ reports: 9, firms: 8 })).toBe("9 reports · 8 firms");
    expect(countsLabel({ reports: 1, firms: 1 })).toBe("1 report · 1 firm");
    expect(countsLabel({ reports: 1, firms: 0 })).toBe("1 report · 0 firms");
  });
});
